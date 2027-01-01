// SPDX-License-Identifier: AGPL-3.0-or-later
// Whether a file is what Phazite makes for a link: one song as Opus (RFC 6716) in an MP4 file (ISO/IEC 14496-12, and
// "Encapsulation of Opus in ISO Base Media File Format"), or its stems, each in a track of its own. Such a file has the
// sound in packets, mostly of 20 ms, and the packets in chunks, those of the tracks in turn, and first of all an index
// that says where they are. A request has only a few milliseconds of computing, so the server follows the index from chunk
// to chunk to the file's end, and looks at each packet in a few of them: enough to notice a file that is mostly something
// else, as whoever makes one can't know which. That nothing was damaged on the way the file's own checksum says, which the
// storage checks.

/** How much of a file to read for its index at first, in bytes. That of a song of five minutes is shorter. */
const firstRead = 64 * 1024;
/** Bytes. More than the index of the longest song needs. */
const longestIndex = 4 * 1024 * 1024;
/** How many bytes for each track, up to the sound, may be something else than the index's tables: too few to hide a file
in. */
const mostBesides = 4096;
/** In one box. */
const mostBoxes = 50;
/** In all tracks together. More than three hours have, with a second in each as Phazite's. */
const mostChunks = 12_000;
/** Bytes. As much as ffmpeg puts into one. No more are read at once, either. */
const longestChunk = 1024 * 1024;
/** In one chunk. As many as ffmpeg makes of a quarter of an hour of silence. */
const mostPackets = 50_000;
/** In all tracks together: as many as the longest index has sizes for. A player needs memory for each, and where they all
have one size the index doesn't get longer with them. */
const mostPacketsInAll = 1_000_000;
/** Seconds between chunks of several tracks that are next to one another: a player reads a moment of all tracks at once. */
const mostApart = 10;
/** Bytes for each 20 ms: as many as Opus has for a frame, and how many those are. */
const largestFrame = 1277;
const samplesPerSecond = 48_000;

/** Why a file isn't one, for whoever writes a program that sends it. */
export class NotOpus extends Error {}

/** MP4 files are made of boxes, and most of those have others inside. */
interface Box {
	name: string;
	/** Where what is in it starts. */
	start: number;
	/** Where it ends, which may be after what there is here of the file. */
	end: number;
}
type Boxes = Map<string, DataView>;

/** What the index says of one track. */
interface Track {
	seconds: number;
	/** How many samples a packet has, and how many bytes. */
	readLength: (packet: number) => number;
	readSize: (packet: number) => number;
	lastPacket: number;
	chunks: Chunk[];
	/** The bytes of its tables in the index. */
	tables: number;
}

/** Some packets of a track, one right after the other: where in the file they are, the first of them, and how many. */
interface Chunk {
	start: number;
	end: number;
	first: number;
	count: number;
}

/** Says how long the sound in each of a file's tracks is, in seconds: there are to be so many. Reads its bytes from one
place to another through `read`. Numbers from 0 to 1 say where to look at it between the start and the end. Throws for a
file that isn't Opus. */
export async function measureSound(
	read: (start: number, end: number) => Promise<Uint8Array>,
	fileSize: number,
	places: number[],
	count = 1
) {
	let front = await read(0, Math.min(firstRead, fileSize));
	const needed = measureFront(front);
	if (needed > front.length) front = await read(0, Math.min(needed, fileSize));
	const { tracks, sound } = readIndex(front, fileSize, count);
	const look = async ({ start, end, chunks }: Piece) => {
		const bytes = await read(start, end);
		for (const { track, chunk } of chunks)
			checkPackets(track, chunk, bytes.subarray(chunk.start - start, chunk.end - start));
	};
	await Promise.all(choosePieces(lineUp(tracks, sound), sound, places).map(look));
	return tracks.map(({ seconds }) => seconds);
}

/** How many bytes of a file to read for its index, by its first ones. */
function measureFront(bytes: Uint8Array) {
	const view = toView(bytes);
	const type = readBox(view, 0);
	if (type.name !== 'ftyp') throw new NotOpus('The file is not an MP4 file.');
	const index = readBox(view, type.end);
	if (index.name !== 'moov') throw new NotOpus('The index does not come first.');
	if (index.end > longestIndex) throw new NotOpus('The index is too long.');
	// With the start of what follows: the box with the sound, before which some programs leave an empty one.
	return index.end + 16;
}

/** Reads the index. Returns the tracks and where the sound is. */
function readIndex(front: Uint8Array, fileSize: number, count: number) {
	const view = toView(front);
	const index = readBox(view, readBox(view, 0).end);
	let sound = readBox(view, index.end);
	if (sound.name === 'free' && sound.start === sound.end) sound = readBox(view, sound.end);
	if (sound.name !== 'mdat' || sound.end !== fileSize) throw new NotOpus('The file has more in it than one sound.');

	const boxes = listBoxes(new DataView(view.buffer, view.byteOffset + index.start, index.end - index.start));
	const songs = boxes.filter(([name]) => name === 'trak');
	if (songs.length !== count) throw new NotOpus(`The file has ${songs.length} tracks, not ${count}.`);
	const unitsPerSecond = read32(getBox(toBoxes(boxes.filter(([name]) => name !== 'trak')), 'mvhd'), 12);
	let chunksLeft = mostChunks;
	const tracks = songs.map(([, song]) => {
		const track = readTrack(readBoxes(song), unitsPerSecond, chunksLeft);
		chunksLeft -= track.chunks.length;
		return track;
	});
	const packets = tracks.reduce((sum, { lastPacket }) => sum + lastPacket + 1, 0);
	if (packets > mostPacketsInAll) throw new NotOpus('The sound is in too many packets.');
	const inTables = tracks.reduce((sum, { tables }) => sum + tables, 0);
	if (index.end > inTables + mostBesides * count) throw new NotOpus('The index has something else in it.');
	return { tracks, sound };
}

/** Reads what the index says of a track, which may have so many chunks. */
function readTrack(track: Boxes, unitsPerSecond: number, most: number): Track {
	const media = openBox(track, 'mdia');
	const about = openBox(media, 'minf');
	const tables = openBox(about, 'stbl');
	if (readName(getBox(media, 'hdlr'), 8) !== 'soun') throw new NotOpus('The file has something other than sound.');
	if (read32(getBox(media, 'mdhd'), 12) !== samplesPerSecond) throw new NotOpus('The index does not count in samples.');
	const source = readBoxes(getBox(openBox(about, 'dinf'), 'dref'), 8);
	// A player would ask for it wherever that is.
	if (source.size !== 1 || read32(getBox(source, 'url '), 0) !== 1) throw new NotOpus('The sound is in another file.');
	const skipped = readHead(getBox(tables, 'stsd'));

	const { chunks, packets } = findChunks(getBox(tables, 'stsc'), getBox(tables, 'stco'), most);
	const readLength = findLengths(getBox(tables, 'stts'), packets);
	const readSize = findSizes(getBox(tables, 'stsz'), packets);
	const lastPacket = packets - 1;
	const seconds = (lastPacket * readLength(0) + readLength(lastPacket) - skipped) / samplesPerSecond;
	if (seconds <= 0) throw new NotOpus('The file has no sound.');
	checkEdit(getBox(openBox(track, 'edts'), 'elst'), skipped, seconds, unitsPerSecond);
	const inTables = ['stsc', 'stco', 'stts', 'stsz'].reduce((sum, name) => sum + getBox(tables, name).byteLength, 0);
	return { seconds, readLength, readSize, lastPacket, chunks, tables: inTables };
}

/** The chunks of all tracks as they are in the file: one right after the other, from the sound's start to its end. */
function lineUp(tracks: Track[], sound: Box) {
	const line = tracks.flatMap((track) => track.chunks.map((chunk) => ({ track, chunk })));
	line.sort((a, b) => a.chunk.start - b.chunk.start);
	if (line[0]?.chunk.start !== sound.start) throw new NotOpus('The sound does not start with the first chunk.');
	let latest = 0;
	line.forEach(({ track, chunk }, index) => {
		const { start, first } = chunk;
		const end = line[index + 1]?.chunk.start ?? sound.end;
		if (end <= start || end > start + longestChunk) throw new NotOpus('The chunks are not where they should be.');
		chunk.end = end;
		const time = first * track.readLength(0);
		if (time < latest - mostApart * samplesPerSecond) throw new NotOpus('The tracks are too far from one another.');
		latest = Math.max(latest, time);
	});
	return line;
}

/** A part of the file to look at, with the chunks in it. */
interface Piece {
	start: number;
	end: number;
	chunks: ReturnType<typeof lineUp>;
}

/** Which parts of the file to look at: each track's first chunk, the file's last, and some between. */
function choosePieces(line: ReturnType<typeof lineUp>, sound: Box, places: number[]) {
	const packets = line.reduce((sum, { chunk }) => sum + chunk.count, 0);
	// By how much of the file each chunk is, with its packets' sizes in the index: a large one is looked at more likely.
	const wholeSize = sound.end - sound.start + 4 * packets;
	const left = places.map((place) => sound.start + place * wholeSize).sort((a, b) => b - a);
	const pieces: Piece[] = [];
	let passed = 0;
	for (const each of line) {
		const { start, end, first, count } = each.chunk;
		passed += count;
		let isChosen = first === 0 || end === sound.end;
		while ((left.at(-1) ?? Infinity) < end + 4 * passed) {
			left.pop();
			isChosen = true;
		}
		if (!isChosen) continue;
		// Neighbours are read together: a request asks for only so many parts.
		const before = pieces.at(-1);
		if (before?.end === start && end <= before.start + longestChunk) {
			before.end = end;
			before.chunks.push(each);
		} else pieces.push({ start, end, chunks: [each] });
	}
	return pieces;
}

/** Checks that the packets of a chunk are as long as the index says, and are all there is in it. */
function checkPackets({ readLength, readSize, lastPacket }: Track, { first, count }: Chunk, bytes: Uint8Array) {
	let at = 0;
	for (let packet = first; packet < first + count; packet += 1) {
		const size = readSize(packet);
		const samples = measurePacket(bytes, at, size);
		// The index leaves out what is over at the end of the last.
		if (packet === lastPacket ? readLength(packet) > samples : readLength(packet) !== samples)
			throw new NotOpus('A packet is not as long as the index says.');
		at += size;
	}
	if (at !== bytes.length) throw new NotOpus('There is something between the packets.');
}

/** Reads how the sound is made. Returns how many samples a player leaves out at the start. */
function readHead(view: DataView) {
	const kinds = readBoxes(view, 8);
	const sound = kinds.get('Opus');
	if (!sound || kinds.size > 1) throw new NotOpus('The sound is not Opus.');
	const head = getBox(readBoxes(sound, 28), 'dOps');
	const [version, channels, mapping] = head.byteLength < 11 ? [] : [0, 1, 10].map((at) => head.getUint8(at));
	if (version !== 0 || mapping !== 0 || (channels !== 1 && channels !== 2))
		throw new NotOpus('The sound is not mono or stereo.');
	return head.getUint16(2);
}

/** A track's chunks, one after the other in the file, and how many packets there are. Where each chunk ends hangs on the
other tracks. */
function findChunks(countBox: DataView, placeBox: DataView, most: number) {
	const counts = readTable(countBox, 3);
	const places = readTable(placeBox, 1);
	if (places.rows > most) throw new NotOpus('The sound is in too many chunks.');
	const chunks: Chunk[] = [];
	let first = 0;
	for (let row = 0; row < counts.rows; row += 1) {
		const count = counts.read(row, 1);
		if (count > mostPackets) throw new NotOpus('A chunk has too many packets.');
		// So many packets have all chunks up to the next row's.
		const next = row + 1 < counts.rows ? counts.read(row + 1, 0) : places.rows + 1;
		if (counts.read(row, 0) !== chunks.length + 1 || next <= chunks.length + 1 || counts.read(row, 2) !== 1)
			throw new NotOpus('The chunks are not in order.');
		while (chunks.length + 1 < next) {
			const start = chunks.length < places.rows ? places.read(chunks.length, 0) : 0;
			if (start <= (chunks.at(-1)?.start ?? 0)) throw new NotOpus('The chunks are not where they should be.');
			chunks.push({ start, end: start, first, count });
			first += count;
		}
	}
	return { chunks, packets: first };
}

/** How many samples a packet has: all have the same, but for the last, which may have fewer. */
function findLengths(view: DataView, packets: number) {
	const { rows, read } = readTable(view, 2);
	const [usual, last] = [read(0, 1), read(rows - 1, 1)];
	const isRight = rows === 1 ? read(0, 0) === packets : rows === 2 && read(0, 0) === packets - 1 && read(1, 0) === 1;
	if (!isRight) throw new NotOpus('The packets are not all as long as one another.');
	return (packet: number) => (packet === packets - 1 ? last : usual);
}

/** How many bytes a packet has. */
function findSizes(view: DataView, packets: number) {
	// Where all have the same size, there is only that.
	const sameSize = read32(view, 4);
	if (read32(view, 8) !== packets || view.byteLength !== 12 + (sameSize ? 0 : 4 * packets))
		throw new NotOpus('The index does not have the size of each packet.');
	return (packet: number) => sameSize || view.getUint32(12 + 4 * packet);
}

/** Checks that a player starts and ends with the song, and leaves out what the encoder has put before it. */
function checkEdit(view: DataView, skipped: number, seconds: number, unitsPerSecond: number) {
	const { rows, read } = readTable(view, 3);
	const isWhole =
		rows === 1 &&
		read(0, 1) === skipped &&
		read(0, 2) === 0x10000 && // the speed: as it is
		Math.abs(read(0, 0) / unitsPerSecond - seconds) < 0.002;
	if (!isWhole) throw new NotOpus('The index has the song start or end somewhere else.');
}

/** How many samples the packet that is there, with so many bytes, has, by the first two of them. */
function measurePacket(bytes: Uint8Array, at: number, size: number) {
	const first = size > 0 ? bytes[at] : undefined;
	if (first === undefined) throw new NotOpus('A packet is empty.');
	const kind = first >> 3;
	const frame =
		kind < 12 ? [480, 960, 1920, 2880][kind & 3] : kind < 16 ? [480, 960][kind & 1] : [120, 240, 480, 960][kind & 3];
	const code = first & 3;
	const frames = code === 0 ? 1 : code < 3 ? 2 : ((size > 1 && bytes[at + 1]) || 0) & 63;
	const samples = frames * (frame ?? 0);
	// No packet has more than 120 ms.
	if (samples > 5760) throw new NotOpus('A packet has too much sound.');
	if (size > largestFrame * Math.ceil(samples / 960)) throw new NotOpus('A packet is larger than Opus has.');
	return samples;
}

/** The box that starts there. */
function readBox(view: DataView, at: number): Box {
	const size = read32(view, at);
	if (size < 8) throw new NotOpus('A box has no size.');
	return { name: readName(view, at + 4), start: at + 8, end: at + size };
}

/** The boxes in one, from a place in it on, by their names. */
const readBoxes = (view: DataView, from = 0) => toBoxes(listBoxes(view, from));

function listBoxes(view: DataView, from = 0) {
	const boxes: [name: string, box: DataView][] = [];
	for (let at = from; at < view.byteLength; ) {
		const { name, start, end } = readBox(view, at);
		if (end > view.byteLength) throw new NotOpus('A box is cut off.');
		if (boxes.length === mostBoxes) throw new NotOpus('The index has something else in it.');
		boxes.push([name, new DataView(view.buffer, view.byteOffset + start, end - start)]);
		at = end;
	}
	return boxes;
}

/** The same by their names: none is there twice. */
function toBoxes(list: ReturnType<typeof listBoxes>): Boxes {
	const boxes = new Map(list);
	if (boxes.size < list.length) throw new NotOpus('The index has a box twice.');
	return boxes;
}

function getBox(boxes: Boxes, name: string) {
	const box = boxes.get(name);
	if (!box) throw new NotOpus(`The index has no "${name}".`);
	return box;
}

const openBox = (boxes: Boxes, name: string) => readBoxes(getBox(boxes, name));

/** A table: how many rows it has, and then they, each with so many numbers. */
function readTable(view: DataView, columns: number) {
	const rows = read32(view, 4);
	if (view.byteLength !== 8 + 4 * columns * rows) throw new NotOpus('A table of the index has another size.');
	return { rows, read: (row: number, column: number) => read32(view, 8 + 4 * (columns * row + column)) };
}

function readName(view: DataView, at: number) {
	const letters = read32(view, at);
	return String.fromCharCode(letters >>> 24, (letters >> 16) & 255, (letters >> 8) & 255, letters & 255);
}

function read32(view: DataView, at: number) {
	if (at + 4 > view.byteLength) throw new NotOpus('The file is cut off.');
	return view.getUint32(at);
}

const toView = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
