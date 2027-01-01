// SPDX-License-Identifier: AGPL-3.0-or-later
// The file that a mix's stems are in, as the listening page reads it: an MP4 file with a track of Opus for each stem,
// about a second of the first one, then of the second, and so on (server/src/opus.ts checks that it is). Its index, which
// comes first, says where each packet of sound is. Of the rest the page asks only for what is about to be heard: the same
// stretch of the song for all stems at once.

export const samplesPerSecond = 48_000;
/** How much earlier than where it is to be heard a stem's sound is decoded, in seconds: only then is it as it should be. */
export const leadIn = 0.32;

/** How many bytes come, are kept and go together. */
const blockSize = 64 * 1024;
/** How many seconds of sound are asked for at first, or after a jump, and how many at most: twice as many each time. */
const firstSpan = 16;
const longestSpan = 32;
/** More is asked for once there are fewer seconds than this ahead. */
const enough = 15;
/** How many seconds are asked for until the song plays. */
const restSpan = 5;
/** How many seconds back are no jump: the browser's time for what is heard goes back a little by itself now and then. */
const stepBack = 1;
/** As much of the file as is kept, in bytes, unless more is about to be heard: what is farthest from that goes. */
const mostKept = 48 * 1024 * 1024;
/** How many blocks further on is soon enough for what is on its way: a request of its own takes time, too. */
const soon = 8;
/** How long to wait each time that something goes wrong, in milliseconds, before it is asked for again: in all about as long
as there is sound at hand for. */
const waits = [500, 1000, 2000, 4000, 8000];
/** How long nothing may come of an answer, in milliseconds, before it is asked for again. */
const longestSilence = 10_000;

/** A stem in the file. */
export interface Track {
	/** How many samples at its start aren't the song's: the encoder needs them. */
	skipped: number;
	/** How many samples each packet has. */
	packetLength: number;
	/** Where each packet starts in the file, and how many bytes it has. */
	starts: Uint32Array;
	sizes: Uint32Array;
}

/** What is being asked for: the next block of it to come, and what breaks it off. */
interface Request {
	next: number;
	readonly stop: AbortController;
}

export class StemFile {
	/** Called when there is more of it here, and when it turns out that it can't be had. */
	onChange = () => {};
	/** The stems in their order, once the index is here. */
	tracks: readonly Track[] = [];
	/** Whether it can't be had: it is gone, say, or there is no connection. */
	hasFailed = false;

	private readonly address: string;
	/** What is here of it, by which block of the file it is. */
	private readonly blocks = new Map<number, Uint8Array>();
	/** How many bytes it has, once that is known. */
	private size = Infinity;
	/** What is to be here, in bytes: the index at first. */
	private start = 0;
	private end: number;
	/** The same in seconds of the song, from where the listener is, and whether the song plays: want(). */
	private from = 0;
	private to = -1;
	private span = firstSpan;
	private isPlaying = false;
	private request: Request | undefined;
	/** How often it went wrong since something came, and what waits then for the next time. */
	private failures = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(address: string, count: number, seconds: number) {
		this.address = address;
		// About how long the index is: for each stem four bytes for each packet of 20 ms, and four for each second.
		this.end = 1024 * (count + 1) + 204 * count * seconds;
		void this.load();
	}

	/** Has what is heard from a moment on, in seconds, be here as far ahead as is of use. Called as the song goes on. */
	want(from: number, isPlaying = true) {
		if (from < this.from - stepBack || from > this.to) {
			this.to = from;
			this.span = firstSpan;
		}
		this.from = from;
		this.isPlaying = isPlaying;
		if (this.tracks.length === 0) return;
		if (!isPlaying) this.to = Math.max(this.to, from + restSpan);
		else if (this.to - from < enough) {
			this.to += this.span;
			this.span = Math.min(2 * this.span, longestSpan);
		}
		this.start = Math.min(...this.tracks.map((track) => track.starts[findPacket(track, from - leadIn)] ?? 0));
		this.end = Math.max(...this.tracks.map((track) => getEnd(track, findPacket(track, this.to))));
		void this.load();
	}

	/** Whether all that is heard from one moment to another is here, in seconds, or to the song's end. */
	has(from: number, to: number) {
		const isHere = (track: Track) => {
			const last = findPacket(track, to);
			for (let packet = findPacket(track, from - leadIn); packet <= last; packet += 1)
				if (!this.hasBytes(track.starts[packet] ?? 0, getEnd(track, packet))) return false;
			return true;
		};
		return this.tracks.length > 0 && this.tracks.every(isHere);
	}

	/** A packet of a stem, if it is here. */
	read(track: Track, packet: number) {
		const start = track.starts[packet] ?? 0;
		const end = getEnd(track, packet);
		return this.hasBytes(start, end) ? this.readBytes(start, end) : undefined;
	}

	/** Has nothing more come, and lets go of what is here. */
	close() {
		this.hasFailed = true;
		this.stop();
		this.blocks.clear();
	}

	private stop() {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.request?.stop.abort();
		this.request = undefined;
	}

	/** Asks for the first of what should be here and isn't, unless that is on its way or something just went wrong. */
	private async load() {
		if (this.hasFailed || this.timer !== undefined) return;
		const last = getBlock(Math.min(this.end, this.size) - 1);
		let next = getBlock(this.start);
		while (next <= last && this.blocks.has(next)) next += 1;
		if (next > last || (this.request && next >= this.request.next && next < this.request.next + soon)) return;
		this.stop();
		let end = next + 1;
		while (end <= last && !this.blocks.has(end)) end += 1;
		const request: Request = { next, stop: new AbortController() };
		this.request = request;
		try {
			await this.take(request, end);
		} catch (error) {
			// Another took its place, which broke it off.
			if (this.request !== request) return;
			this.stop();
			this.fail(error);
			return;
		}
		if (this.request !== request) return;
		this.request = undefined;
		void this.load();
	}

	/** Tries again after a while, if there is a point in that. */
	private fail(error: unknown) {
		const wait = error instanceof Refusal ? undefined : waits[this.failures];
		this.failures += 1;
		if (wait === undefined) {
			this.hasFailed = true;
			this.onChange();
			return;
		}
		this.timer = setTimeout(() => {
			this.timer = undefined;
			void this.load();
		}, wait);
	}

	/** Takes what comes of the file, from the request's next block up to another. */
	private async take(request: Request, end: number) {
		const { signal } = request.stop;
		const range = `bytes=${request.next * blockSize}-${end * blockSize - 1}`;
		const response = await inTime(fetch(this.address, { headers: { Range: range }, signal }));
		if (response.status !== 206 || !response.body) {
			// It isn't there any more, say, or whoever has it can only send it whole.
			const isFinal = response.status < 500 && ![408, 429].includes(response.status);
			throw new (isFinal ? Refusal : Error)(`The stems' file answered ${response.status}.`);
		}
		this.size = Number(response.headers.get('Content-Range')?.split('/')[1]) || this.size;
		const reader = response.body.getReader();
		let block = new Uint8Array(blockSize);
		let filled = 0;
		for (;;) {
			const { done, value } = await inTime(reader.read());
			if (done || signal.aborted) break;
			const before = request.next;
			for (let at = 0; at < value.length; ) {
				const part = value.subarray(at, at + blockSize - filled);
				block.set(part, filled);
				at += part.length;
				filled += part.length;
				if (filled < blockSize) continue;
				this.keep(request.next, block);
				request.next += 1;
				block = new Uint8Array(blockSize);
				filled = 0;
			}
			if (request.next > before) this.tellMore();
		}
		if (signal.aborted || request.next === end) return;
		// The file's last block is shorter than the others.
		if (request.next * blockSize + filled !== this.size) throw new Error("The stems' file was cut off.");
		this.keep(request.next, block.subarray(0, filled));
		this.tellMore();
	}

	private keep(index: number, block: Uint8Array) {
		this.blocks.set(index, block);
		this.failures = 0;
		if (this.blocks.size * blockSize <= mostKept) return;
		const first = getBlock(this.start);
		const last = getBlock(this.end - 1);
		const getDistance = (block: number) => Math.max(first - block, block - last);
		const farthest = [...this.blocks.keys()].reduce((far, it) => (getDistance(it) > getDistance(far) ? it : far));
		// It would be asked for again.
		if (getDistance(farthest) > 0) this.blocks.delete(farthest);
	}

	/** Reads the index, unless it was here before, and tells that there is more. */
	private tellMore() {
		if (this.tracks.length === 0) {
			let end = 0;
			while (this.blocks.has(getBlock(end))) end += blockSize;
			const index = readIndex(this.readBytes(0, Math.min(end, this.size)));
			// It may be longer than it was thought to be.
			if (typeof index === 'number') {
				this.end = Math.max(this.end, index);
				return;
			}
			this.tracks = index;
			this.want(this.from, this.isPlaying);
		}
		this.onChange();
	}

	private hasBytes(start: number, end: number) {
		for (let block = getBlock(start); block * blockSize < end; block += 1) if (!this.blocks.has(block)) return false;
		return true;
	}

	/** Bytes of the file that are here, from one place to another. */
	private readBytes(start: number, end: number) {
		const bytes = new Uint8Array(end - start);
		for (let at = start; at < end; ) {
			const from = getBlock(at) * blockSize;
			const part = this.blocks.get(getBlock(at))?.subarray(at - from, end - from);
			if (!part?.length) break;
			bytes.set(part, at - start);
			at += part.length;
		}
		return bytes;
	}
}

/** What will be the same however often it is asked for. */
class Refusal extends Error {}

/** What is on its way, unless that takes too long: an answer may stop coming, and nobody says so. */
function inTime<T>(coming: Promise<T>) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error('Nothing came.')), longestSilence);
	});
	return Promise.race([coming, late]).finally(() => clearTimeout(timer));
}

const getBlock = (byte: number) => Math.floor(byte / blockSize);

const getEnd = ({ starts, sizes }: Track, packet: number) => (starts[packet] ?? 0) + (sizes[packet] ?? 0);

/** The packet of a stem that has the sound of a moment, in seconds, or the nearest there is. */
export function findPacket({ skipped, packetLength, starts }: Track, seconds: number) {
	const packet = Math.floor((seconds * samplesPerSecond + skipped) / packetLength);
	return Math.min(Math.max(packet, 0), starts.length - 1);
}

/** Reads the index, by the file's first bytes. Returns how many of those it takes instead, where there are fewer. */
export function readIndex(bytes: Uint8Array): Track[] | number {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const index = listBoxes(view, 0, view.byteLength).find(({ name }) => name === 'moov');
	if (!index) throw new Refusal('The file has no index.');
	if (index.end > view.byteLength) return index.end;
	const tracks = listBoxes(view, index.start, index.end).filter(({ name }) => name === 'trak');
	return tracks.map((track) => readTrack(view, track));
}

function readTrack(view: DataView, track: Box): Track {
	const tables = openBox(view, track, 'mdia', 'minf', 'stbl');
	const readTable = (name: string): Table => {
		// It has a version first, which says nothing here.
		const start = openBox(view, tables, name).start + 4;
		return (number) => view.getUint32(start + 4 * number);
	};
	const [lengths, rows, places, sizeTable] = [readTable('stts'), readTable('stsc'), readTable('stco'), readTable('stsz')];
	const sameSize = sizeTable(0);
	const count = sizeTable(1);
	const sizes = new Uint32Array(count).map((_, packet) => sameSize || sizeTable(2 + packet));
	const starts = new Uint32Array(count);
	// Each row says from which chunk on there are how many packets in one.
	let packet = 0;
	for (let row = 0; row < rows(0); row += 1) {
		const next = row + 1 < rows(0) ? rows(4 + 3 * row) : places(0) + 1;
		for (let chunk = rows(1 + 3 * row); chunk < next; chunk += 1) {
			let at = places(chunk);
			for (let left = rows(2 + 3 * row); left > 0; left -= 1) {
				starts[packet] = at;
				at += sizes[packet] ?? 0;
				packet += 1;
			}
		}
	}
	// What a player needs to know of the sound is behind what is said of any kind, and of how many kinds there are.
	const kinds = openBox(view, tables, 'stsd');
	const kind = openBox(view, { ...kinds, start: kinds.start + 8 }, 'Opus');
	const head = openBox(view, { ...kind, start: kind.start + 28 }, 'dOps');
	return { skipped: view.getUint16(head.start + 2), packetLength: lengths(2), starts, sizes };
}

/** The numbers in a table, by which of them it is: how many rows it has first. */
type Table = (number: number) => number;

/** MP4 files are made of boxes, and most of those have others inside. */
interface Box {
	name: string;
	/** Where what is in it starts, and where it ends. */
	start: number;
	end: number;
}

function listBoxes(view: DataView, start: number, end: number) {
	const boxes: Box[] = [];
	for (let at = start; at + 8 <= end; ) {
		const size = view.getUint32(at);
		if (size < 8) throw new Refusal('A box has no size.');
		const letters = [4, 5, 6, 7].map((letter) => view.getUint8(at + letter));
		boxes.push({ name: String.fromCharCode(...letters), start: at + 8, end: at + size });
		at += size;
	}
	return boxes;
}

function openBox(view: DataView, box: Box, ...names: string[]) {
	return names.reduce((outer, name) => {
		const inner = listBoxes(view, outer.start, outer.end).find((it) => it.name === name);
		if (!inner) throw new Refusal(`The index has no "${name}".`);
		return inner;
	}, box);
}
