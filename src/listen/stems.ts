// SPDX-License-Identifier: AGPL-3.0-or-later
// A mix's stems as they play on the listening page: in time with one another to the sample, each of them on or off. The
// browser's decoders make sound of what is in their file (stem-file.ts) a few seconds ahead, and that plays in pieces, each
// right after the one before. To the player (player.ts) they are like the page's audio element, and go by its names: what
// that does with the whole mix, they do with what is on of it.

import { findPacket, leadIn, samplesPerSecond, StemFile, type Track } from './stem-file.ts';

/** How long a piece is, in samples and in seconds. */
const pieceLength = 12_000;
const pieceTime = pieceLength / samplesPerSecond;
/** When a start may be, in the browser's time for sound: at a multiple of this, so that each piece is at a whole sample. */
const startStep = 1 / 64;
/** How soon a start may be, in seconds, and how late a piece may be handed on. */
const soonest = 0.03;
const latest = 0.01;
/** How far ahead of what is heard the sound is decoded, in seconds, and how far while it waits to be started. */
const decodedAhead = 3;
const decodedAtRest = 0.5;
/** How much is decoded at a time, in seconds: the rest of the page goes on between. */
const decodedAtOnce = 0.5;
/** How much of the file is to be here for a start, in seconds, and for going on after there was no more to play. */
const enough = 1;
const enoughAgain = 4;
/** How soon the stems join the mix that plays, in seconds, where they are ready by then, and at most, and how far that may
be by then from where it was thought to be. */
const joinsIn = 0.25;
const joinsInAtMost = 2;
const joinsWithin = 0.1;
/** How long what starts or stops in the middle of the song fades, in seconds, and what is switched on or off. */
const fadeIn = 0.005;
const fadeOut = 0.01;
/** How often it is seen to that the sound goes on, in milliseconds. */
const beat = 100;
/** How long the browser's sound stays on for a song that has stopped, in milliseconds. */
const restsAfter = 10_000;
/** How long it may take to come on, in milliseconds: headphones without a wire may need a second or two. */
const comesOnWithin = 5000;
/** How soon after a jump another is one of a row, in milliseconds: the last of those is the one to get ready for. */
const rowOfJumps = 200;
/** How long it waits for the next of them, and after a stop for what comes of that. */
const lastOfJumps = 100;

/** The browser's sound. There is one on the page, which is allowed to sound once a press began it. */
let context: AudioContext | undefined;
/** What switches it off after a while, and whether that did so and it isn't on again yet: its own state may say so late. */
let untilOff: ReturnType<typeof setTimeout> | undefined;
let isOff = false;

/** Has the browser's sound on, if the browser lets it: isOn(). To be called in a press. */
function switchOn() {
	context ??= new AudioContext({ sampleRate: samplesPerSecond, latencyHint: 'balanced' });
	clearTimeout(untilOff);
	context.resume().then(
		() => (isOff = false),
		() => {}
	);
	// So that an iPhone's mute switch is for its ringing only, as with other music.
	const { audioSession } = navigator as Navigator & { audioSession?: { type: string } };
	if (audioSession) audioSession.type = 'playback';
	return context;
}

function switchOff() {
	isOff = true;
	void context?.suspend();
}

/** Has it off after a while, which a battery notices, unless it is to be on again by then. */
function switchOffLater() {
	clearTimeout(untilOff);
	untilOff = setTimeout(switchOff, restsAfter);
}

const isOn = () => context?.state === 'running' && !isOff;

/** Whether the browser can play stems: some can't decode a sound by the packet. */
export async function canPlayStems() {
	if (typeof AudioDecoder === 'undefined') return false;
	const { supported = false } = await AudioDecoder.isConfigSupported(opus).catch(() => ({ supported: false }));
	return supported;
}

const opus = { codec: 'opus', sampleRate: samplesPerSecond, numberOfChannels: 2 };

/** Something else that plays the song, whose place the stems take: as it is now, and to be told as they do. */
interface Joining {
	readonly whole: Pick<HTMLAudioElement, 'currentTime' | 'paused'>;
	readonly onJoined: () => void;
	/** How soon they try to, in seconds, and when that is, in the browser's time for sound. */
	isIn: number;
	start: number;
	timer?: ReturnType<typeof setTimeout>;
}

export class StemPlayer extends EventTarget {
	paused = true;
	ended = false;
	readonly seeking = false;
	readonly playbackRate = 1;

	private readonly context: AudioContext;
	private readonly file: StemFile;
	/** How long the song is, and where it is or starts next, in samples. */
	private readonly length: number;
	private place = 0;
	private on: readonly boolean[];
	private run: Run | undefined;
	private joining: Joining | undefined;
	/** Whether they can't be heard any more: their file is gone, say. */
	private isOver = false;
	/** Whether there was no more to play, while there still isn't. */
	private isDry = false;
	/** How often a decoder gave up since one went well. */
	private failures = 0;
	private timer: ReturnType<typeof setInterval> | undefined;
	/** Whether the browser's sound came on since a press asked for it. */
	private cameOn = false;
	/** Its time at the last beat, in seconds, and for how long that has stood still though it shouldn't, in milliseconds. */
	private clock = 0;
	private silentFor = 0;
	private untilReady: ReturnType<typeof setTimeout> | undefined;
	private jumpedAt = -rowOfJumps;

	/** Starts to load them, from a moment of the song on, in seconds, more of them if it plays. To be made in a press. */
	constructor(address: string, count: number, seconds: number, from: number, isPlaying: boolean) {
		super();
		this.context = switchOn();
		this.length = Math.round(seconds * samplesPerSecond);
		this.on = Array.from({ length: count }, () => true);
		this.file = new StemFile(address, count, seconds);
		this.file.want(from, isPlaying);
		this.file.onChange = () => this.goOn();
		this.context.addEventListener('statechange', this.onState);
		this.rest();
	}

	/** Whether the song is as it is without them: all are on. */
	get isWhole() {
		return this.on.every(Boolean);
	}

	/** Whether they are about to take the place of what plays the song: join(). */
	get isJoining() {
		return this.joining !== undefined;
	}

	/** Says which are heard, in their order. */
	setOn(on: readonly boolean[]) {
		this.on = on;
		this.run?.setOn(on);
	}

	/** Where the song is, in seconds, by what is heard. */
	get currentTime() {
		return (this.paused ? this.place : (this.run?.place ?? this.place)) / samplesPerSecond;
	}

	set currentTime(seconds: number) {
		this.drop();
		this.place = Math.round(seconds * samplesPerSecond);
		this.ended = this.place >= this.length;
		this.isDry = false;
		const isOneOfARow = performance.now() - this.jumpedAt < rowOfJumps;
		this.jumpedAt = performance.now();
		this.goOnIn(isOneOfARow ? lastOfJumps : 0);
	}

	async play() {
		if (!this.paused) return;
		if (this.ended) this.currentTime = 0;
		this.paused = false;
		this.wake();
		this.goOnIn(0);
	}

	pause() {
		if (this.paused) return;
		this.keepPlace();
		this.stop();
		this.goOnIn(lastOfJumps);
	}

	/** Takes the place of something that plays the song, right where that is by then, and tells as it does. */
	join(whole: Joining['whole'], onJoined: () => void) {
		this.wake();
		if (this.joining) return;
		this.drop();
		this.joining = { whole, onJoined, isIn: joinsIn, start: 0 };
		this.goOn();
	}

	/** Doesn't do so after all. */
	leave() {
		if (!this.joining) return;
		this.drop();
		this.rest();
	}

	/** Lets go of all there is of them. */
	close() {
		this.isOver = true;
		this.drop();
		this.rest();
		clearTimeout(this.untilReady);
		this.file.close();
		this.context.removeEventListener('statechange', this.onState);
	}

	//==============================================================================

	/** Goes on from where the song is now after so many milliseconds, unless it is elsewhere by then. */
	private goOnIn(wait: number) {
		clearTimeout(this.untilReady);
		this.untilReady = setTimeout(() => {
			this.untilReady = undefined;
			this.goOn();
		}, wait);
	}

	/** Does what is to be done next: has the file's next part come, has it decoded, and hands it on to be heard. */
	private goOn() {
		if (this.isOver) return;
		if (this.file.hasFailed) return this.fail();
		if (this.joining) return this.goAlong(this.joining);
		// All on, and not playing, they aren't what is heard next.
		if ((this.paused && this.isWhole) || this.untilReady !== undefined) return;
		if (this.ended) return this.paused ? undefined : this.stop();
		this.file.want(this.currentTime, !this.paused);
		this.run ??= this.begin(this.place);
		const { run } = this;
		run?.decode(this.paused ? decodedAtRest : decodedAhead);
		if (!run || this.paused) return;
		if (!run.isPlaying) {
			const hasEnough = this.file.has(this.currentTime, this.currentTime + (this.isDry ? enoughAgain : enough));
			if (!this.isHeard || !run.isReady || !hasEnough) return;
			this.isDry = false;
			run.start(findStart(this.context.currentTime + soonest));
		}
		run.handOn();
		if (run.hasEnded) {
			this.place = this.length;
			this.ended = true;
			this.stop();
		} else if (run.isOut) {
			run.hold();
			this.isDry = true;
			this.tell('waiting');
		}
	}

	/** Gets ready to take the place of what plays the song, and does so. */
	private goAlong(joining: Joining) {
		const { context, file } = this;
		const { whole } = joining;
		file.want(whole.currentTime);
		if (!this.isHeard) return;
		const now = context.currentTime;
		if (!this.run) {
			if (!file.has(whole.currentTime, whole.currentTime + joining.isIn + enough)) return;
			joining.start = findStart(now + joining.isIn);
			// What is handed on for that moment is heard a little later, and the song is further on by then.
			const place = whole.currentTime + joining.start - getHeard(context);
			this.run = this.begin(Math.round(place * samplesPerSecond));
		}
		const { run } = this;
		if (!run) return;
		run.decode(decodedAhead);
		if (!run.isPlaying) {
			if (now + soonest > joining.start) {
				// It wasn't ready in time. The next is further off.
				joining.isIn = Math.min(2 * joining.isIn, joinsInAtMost);
				return this.dropRun();
			}
			if (!run.isReady) return;
			// The song may have been sent elsewhere meanwhile, or wait for its own sound.
			const off = whole.currentTime + joining.start - getHeard(context) - run.place / samplesPerSecond;
			if (Math.abs(off) > joinsWithin) return this.dropRun();
			run.start(joining.start);
			joining.timer = setTimeout(
				() => {
					// The song may have been stopped right now. Or the browser's time stands still, and they aren't heard.
					if (whole.paused || context.currentTime < joining.start - joinsWithin) return this.dropRun();
					this.joining = undefined;
					this.paused = false;
					this.ended = false;
					joining.onJoined();
				},
				(joining.start - now) * 1000
			);
		}
		run.handOn();
	}

	private begin(from: number) {
		if (this.file.tracks.length === 0) return undefined;
		const run = new Run(this.context, this.file, from, this.length, this.on);
		run.onChange = () => this.goOn();
		run.onFail = () => this.beginAnew();
		return run;
	}

	/** Goes on with new decoders after one gave up, a few times. Browsers take back what isn't used, for one thing. */
	private beginAnew() {
		this.keepPlace();
		this.dropRun();
		// While nothing plays, not before it is to.
		if (this.paused && !this.joining) return;
		this.failures += 1;
		if (this.failures > 2) this.fail();
		else this.goOn();
	}

	/** Leaves the song where it is, for something else to go on with it. */
	private fail() {
		this.place = Math.round(this.currentTime * samplesPerSecond);
		this.isOver = true;
		this.drop();
		this.rest();
		this.tell('error');
	}

	private stop() {
		this.drop();
		this.paused = true;
		this.rest();
		this.tell('pause');
	}

	/** Keeps where the song is by what is heard, which is about to end. */
	private keepPlace() {
		this.place = Math.round(this.currentTime * samplesPerSecond);
		this.ended = this.place >= this.length;
	}

	/** Ends what sounds, and what would. */
	private drop() {
		this.dropRun();
		this.joining = undefined;
	}

	/** Only that, and not that they are to take the place of something: they try anew. */
	private dropRun() {
		clearTimeout(this.joining?.timer);
		this.run?.stop();
		this.run = undefined;
	}

	/**
	 * Whether what starts now is heard. The browser's sound may say that it is on while its time stands still, as iPhones
	 * have had it after a while in the background (WebKit bug 276016).
	 */
	private get isHeard() {
		return isOn() && this.silentFor <= beat;
	}

	/** Has the browser's sound on, and sees to it that what plays goes on. */
	private wake() {
		switchOn();
		this.cameOn = isOn();
		this.silentFor = 0;
		this.timer ??= setInterval(() => {
			const { currentTime } = this.context;
			this.silentFor = currentTime > this.clock ? 0 : this.silentFor + beat;
			this.clock = currentTime;
			// Not without another press, say. One that stands still goes on again once it was off.
			if (this.silentFor > comesOnWithin) {
				this.fail();
				return switchOff();
			}
			this.goOn();
			if (!this.paused) this.tell(this.isHeard ? 'timeupdate' : 'waiting');
			if (this.run && this.run.playedFor > 10) this.failures = 0;
		}, beat);
	}

	/** Needs the browser's sound no more. */
	private rest() {
		clearInterval(this.timer);
		this.timer = undefined;
		switchOffLater();
	}

	/** The browser may end the sound by itself: for a call, say, or where its window goes to the background on a phone. */
	private readonly onState = () => {
		if (isOn()) {
			this.cameOn = true;
			return this.goOn();
		}
		// It went off as it was to, before the press that has it on again.
		if (!this.cameOn) return;
		this.cameOn = false;
		// What they were about to take the place of goes on.
		if (this.joining) this.dropRun();
		else this.pause();
	};

	private tell(type: string) {
		queueMicrotask(() => this.dispatchEvent(new Event(type)));
	}
}

//==============================================================================

/** A stem, as it is decoded and heard. */
interface Line {
	readonly track: Track;
	readonly decoder: AudioDecoder;
	readonly gain: GainNode;
	/** The next packet to decode. */
	packet: number;
	/** Up to where there is sound, in samples of the song. */
	end: number;
	/** What is decoded and isn't handed on yet, by which piece it is. */
	readonly pieces: Map<number, AudioBuffer>;
}

/** The stems from one place of the song on, until the song stops or goes elsewhere. */
class Run {
	/** Called when there is another piece of a stem. */
	onChange = () => {};
	/** Called when a decoder gave up. */
	onFail = () => {};

	private readonly context: AudioContext;
	private readonly file: StemFile;
	private readonly from: number;
	private readonly length: number;
	private readonly lines: readonly Line[];
	private readonly gate: GainNode;
	private readonly sources = new Set<AudioBufferSourceNode>();
	/** Which piece is handed on next, which it started with, or went on with after it was held, and when that is heard. */
	private next = 0;
	private first = 0;
	private startsAt: number | undefined;

	/** From a place on, in samples, in a song that is so long. */
	constructor(context: AudioContext, file: StemFile, from: number, length: number, on: readonly boolean[]) {
		this.context = context;
		this.file = file;
		this.from = from;
		this.length = length;
		this.gate = new GainNode(context);
		this.gate.connect(context.destination);
		this.lines = file.tracks.map((track, index) => {
			const gain = new GainNode(context, { gain: on[index] ? 1 : 0 });
			gain.connect(this.gate);
			const decoder = new AudioDecoder({ output: (data) => this.take(line, data), error: () => this.onFail() });
			const packet = findPacket(track, from / samplesPerSecond - leadIn);
			const line: Line = { track, decoder, gain, packet, end: from, pieces: new Map() };
			decoder.configure(opus);
			return line;
		});
	}

	setOn(on: readonly boolean[]) {
		for (const [index, { gain }] of this.lines.entries())
			gain.gain.setTargetAtTime(on[index] ? 1 : 0, this.context.currentTime, fadeIn);
	}

	get isPlaying() {
		return this.startsAt !== undefined;
	}

	/** Where the song is by what is heard, in samples. */
	get place() {
		const first = this.getPlace(this.first);
		if (this.startsAt === undefined) return first;
		const heard = first + (getHeard(this.context) - this.startsAt) * samplesPerSecond;
		return Math.min(Math.max(heard, first), this.getPlace(this.next));
	}

	/** For how long it has played, in seconds, since it started or went on. */
	get playedFor() {
		return this.startsAt === undefined ? 0 : this.context.currentTime - this.startsAt;
	}

	/** Whether the next piece is there, of every stem. */
	get isReady() {
		const end = this.getPlace(this.next + 1);
		return this.getPlace(this.next) < this.length && this.lines.every((line) => line.end >= end);
	}

	/** Whether the next piece isn't there though it should be handed on by now. */
	get isOut() {
		return this.getPlace(this.next) < this.length && this.getTime(this.next) < this.context.currentTime + soonest;
	}

	/** Whether all there is was heard. */
	get hasEnded() {
		return this.startsAt !== undefined && this.place >= this.length;
	}

	/** Has the stems decoded so many seconds ahead of what is heard, a part at a time. */
	decode(ahead: number) {
		const ready = Math.min(...this.lines.map(({ end }) => end));
		const to = Math.min(this.place + ahead * samplesPerSecond, ready + decodedAtOnce * samplesPerSecond);
		for (const line of this.lines) {
			const { track, decoder } = line;
			const { length } = track.sizes;
			if (line.packet === length || decoder.state === 'closed') continue;
			while (line.packet < length && line.packet * track.packetLength - track.skipped < to) {
				const data = this.file.read(track, line.packet);
				if (!data) break;
				const timestamp = (line.packet * track.packetLength * 1e6) / samplesPerSecond;
				decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp, data }));
				line.packet += 1;
			}
			if (line.packet === length) void this.finish(line);
		}
	}

	/** Starts, or goes on after it was held, at a moment of the browser's time for sound. */
	start(time: number) {
		this.first = this.next;
		this.startsAt = time;
		const { gain } = this.gate;
		// The song's very start isn't faded.
		gain.setValueAtTime(this.getPlace(this.next) > 0 ? 0 : 1, time);
		gain.linearRampToValueAtTime(1, time + fadeIn);
	}

	/** Hands on the pieces that are there, to be heard when they should be. */
	handOn() {
		while (this.isReady && this.getTime(this.next) > this.context.currentTime + latest) {
			const time = this.getTime(this.next);
			for (const { gain, pieces } of this.lines) {
				const buffer = pieces.get(this.next);
				pieces.delete(this.next);
				// A stem may be over before the song is.
				if (!buffer) continue;
				const source = new AudioBufferSourceNode(this.context, { buffer });
				source.onended = () => {
					this.sources.delete(source);
					source.disconnect();
				};
				source.connect(gain);
				source.start(time);
				this.sources.add(source);
			}
			this.next += 1;
		}
	}

	/** Waits for the next piece, which isn't there in time. */
	hold() {
		if (this.startsAt === undefined) return;
		this.gate.gain.setTargetAtTime(0, this.getTime(this.next) - fadeOut, fadeOut / 4);
		this.first = this.next;
		this.startsAt = undefined;
	}

	stop() {
		const { currentTime } = this.context;
		this.onChange = this.onFail = () => {};
		this.gate.gain.cancelScheduledValues(currentTime);
		this.gate.gain.setTargetAtTime(0, currentTime, fadeOut / 4);
		for (const source of this.sources) source.stop(currentTime + 2 * fadeOut);
		for (const { decoder } of this.lines) if (decoder.state !== 'closed') decoder.close();
		setTimeout(() => this.gate.disconnect(), 20 * fadeOut * 1000);
	}

	/** Where a piece starts, in samples of the song: one past the end, there. */
	private getPlace(piece: number) {
		return Math.min(this.from + piece * pieceLength, this.length);
	}

	/** When a piece is heard, in the browser's time for sound. */
	private getTime(piece: number) {
		return (this.startsAt ?? 0) + (piece - this.first) * pieceTime;
	}

	/** Takes what was decoded of a stem into the pieces it is part of. */
	private take(line: Line, data: AudioData) {
		const start = Math.round((data.timestamp * samplesPerSecond) / 1e6) - line.track.skipped;
		const end = Math.min(start + data.numberOfFrames, this.length);
		const before = line.end;
		// Both sides, or the one there is for both. WebKitGTK crashes where only a part of them is asked for.
		const sides = [0, data.numberOfChannels - 1].map((planeIndex) => {
			const side = new Float32Array(data.numberOfFrames);
			data.copyTo(side, { planeIndex, format: 'f32-planar' });
			return side;
		});
		data.close();
		for (let at = Math.max(start, before); at < end; ) {
			const piece = Math.floor((at - this.from) / pieceLength);
			const length = this.getPlace(piece + 1) - this.getPlace(piece);
			const offset = at - this.getPlace(piece);
			const next = Math.min(at + length - offset, end);
			const buffer =
				line.pieces.get(piece) ?? new AudioBuffer({ length, numberOfChannels: 2, sampleRate: samplesPerSecond });
			line.pieces.set(piece, buffer);
			sides.forEach((side, channel) => buffer.copyToChannel(side.subarray(at - start, next - start), channel, offset));
			at = next;
		}
		line.end = Math.max(before, end);
		if (this.countPieces(line.end) > this.countPieces(before)) this.onChange();
	}

	/** Has a stem's last sound come out of its decoder. After that there is silence. */
	private async finish(line: Line) {
		try {
			await line.decoder.flush();
		} catch {
			// It was closed, or gave up, which it has told.
			return;
		}
		line.end = this.length;
		this.onChange();
	}

	/** How many pieces there are whole up to a place in the song. */
	private countPieces(place: number) {
		return place >= this.length ? Infinity : Math.floor((place - this.from) / pieceLength);
	}
}

/** The next moment from which a start can be, in the browser's time for sound. */
function findStart(time: number) {
	return Math.ceil(time / startStep) * startStep;
}

/** What is heard at this moment, in the browser's time for sound: that is ahead of it by what is on its way to the ear. */
function getHeard(context: AudioContext) {
	const { currentTime } = context;
	const { contextTime = 0, performanceTime = 0 } = context.getOutputTimestamp();
	const heard = contextTime + (performance.now() - performanceTime) / 1000;
	// Not every browser knows, and none at the very start.
	if (contextTime > 0 && heard <= currentTime && heard > currentTime - 1) return heard;
	return currentTime - (context.outputLatency || context.baseLatency || 0);
}
