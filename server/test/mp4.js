// SPDX-License-Identifier: AGPL-3.0-or-later
// Makes MP4 files of Opus for the tests, as Phazite makes them: each packet says how much sound it has, as real ones do,
// and has none in it.

/** The first byte of a packet with 20 ms of stereo sound. */
export const frame20 = 0xfc;

/** A packet of this many bytes, whose content differs from one to the next. */
export function makePacket(bytes, index = 0) {
	const packet = Buffer.alloc(bytes, (index * 31 + 1) % 251);
	packet[0] = frame20;
	return packet;
}

function writeNumbers(bytes, numbers) {
	const written = Buffer.alloc(bytes * numbers.length);
	numbers.forEach((number, index) => written.writeUIntBE(number, bytes * index, bytes));
	return written;
}
const write8 = (...numbers) => writeNumbers(1, numbers);
const write16 = (...numbers) => writeNumbers(2, numbers);
const write32 = (...numbers) => writeNumbers(4, numbers);

/** A box with these in it, letters or bytes. */
export function makeBox(name, ...contents) {
	const inside = Buffer.concat(contents.map((content) => Buffer.from(content, 'latin1')));
	return Buffer.concat([write32(8 + inside.length), Buffer.from(name, 'latin1'), inside]);
}

const makeTable = (name, rows) => makeBox(name, write32(0, rows.length), writeNumbers(4, rows.flat()));

/** What goes into the file of a song this long, and what of that is to be something else: `changes`. */
export function describeSong({ seconds = 2, packetBytes = 640, skipped = 312, ...changes } = {}) {
	const samples = Math.round(seconds * 48_000) + skipped;
	const count = Math.ceil(samples / 960);
	const whole = { version: 0, channels: 2, skipped, mapping: 0 };
	return {
		packets: Array.from({ length: count }, (_, index) => makePacket(packetBytes, index)),
		// How many packets have how many samples. The last has what is left.
		lengths: [
			[count - 1, 960],
			[1, samples - 960 * (count - 1)],
		].filter(([times]) => times > 0),
		head: whole,
		// How long the song is, where it starts in the sound, and how fast it goes.
		edits: [[samples - skipped, skipped, 0x10000]],
		samplesPerSecond: 48_000,
		// How many packets each chunk has, but the last, which has what is left. Or how many each has: `counts`.
		perChunk: 50,
		// How many bytes each packet has, where the index says it once for all.
		sameSize: 0,
		kind: 'soun',
		codec: 'Opus',
		/** Where a player finds the sound: in this file. */
		source: makeBox('url ', write32(1)),
		/** What a file has besides: in the box that says what it is, before what is said of the sound, before the chunks'
		rows, behind the packets' sizes, in the index, and between it and the sound. */
		brands: '',
		kinds: [],
		noChunks: [],
		hidden: '',
		inside: [],
		between: [],
		...changes,
	};
}

/** The file of a song that is described so. */
export const writeSong = (song) => writeTracks([song]);

/** A file with a track for each of these: the first chunk of each, then the second of each, and so on, or, if `areApart`,
all of the first track, then all of the second. What it has besides is as the first one says. */
export function writeTracks(songs, { areApart = false } = {}) {
	const [{ brands, inside, between }] = songs;
	const type = makeBox('ftyp', 'isom', write32(512), 'isom', 'iso2', 'mp41', brands);
	const chunks = songs.flatMap((song, track) => makeChunks(song).map((chunk, turn) => ({ ...chunk, track, turn })));
	if (!areApart) chunks.sort((a, b) => a.turn - b.turn || a.track - b.track);
	/** The index has where each chunk starts in the file, which hangs on how long the index is. */
	const writeIndex = (start) => {
		const places = songs.map(() => []);
		let at = start;
		for (const { track, bytes } of chunks) {
			places[track].push(at);
			at += bytes.length;
		}
		const tracks = songs.map((song, track) => writeTrack(song, track + 1, places[track]));
		const samples = Math.max(...songs.map(countSamples));
		const times = [write32(0, 0, 0, 48_000, samples, 0x10000), write16(0x100, 0, 0, 0, 0, 0)];
		const head = makeBox('mvhd', ...times, matrix, write32(0, 0, 0, 0, 0, 0, songs.length + 1));
		return makeBox('moov', head, ...tracks, ...inside);
	};
	const start = type.length + writeIndex(0).length + between.reduce((sum, { length }) => sum + length, 0) + 8;
	const sound = Buffer.concat(chunks.map(({ bytes }) => bytes));
	return Buffer.concat([type, writeIndex(start), ...between, makeBox('mdat', sound)]);
}

const matrix = write32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
const countSamples = ({ lengths }) => lengths.reduce((sum, [times, length]) => sum + times * length, 0);

/** The chunks of a song, each with its packets, one right after the other. */
function makeChunks({ packets, perChunk, counts }) {
	const asMany = Array.from({ length: Math.ceil(packets.length / perChunk) }, (_, chunk) =>
		Math.min(perChunk, packets.length - chunk * perChunk)
	);
	let next = 0;
	return (counts ?? asMany).map((count) => {
		const first = next;
		next += count;
		return { count, bytes: Buffer.concat(packets.slice(first, next)) };
	});
}

function writeTrack(song, number, places) {
	const { packets, lengths, head, edits, samplesPerSecond, sameSize, kind, codec, source, kinds, noChunks, hidden } = song;
	const samples = countSamples(song);
	const sizes = sameSize ? [] : packets.map(({ length }) => length);
	// How many packets a chunk has, where it hasn't as many as the one before.
	const perChunks = makeChunks(song)
		.map(({ count }, chunk, all) => ({ row: [chunk + 1, count, 1], isNew: count !== all[chunk - 1]?.count }))
		.flatMap(({ row, isNew }) => (isNew ? [row] : []));
	const [first, last] = [write8(head.version, head.channels), write8(head.mapping)];
	const sound = makeBox(
		codec,
		write16(0, 0, 0, 1, 0, 0, 0, 0, head.channels, 16, 0, 0, 48_000, 0),
		makeBox('dOps', first, write16(head.skipped), write32(48_000), write16(0), last)
	);
	return makeBox(
		'trak',
		makeBox('tkhd', write32(3, 0, 0, number, 0, samples, 0, 0), write16(0, 0, 0x100, 0), matrix, write32(0, 0)),
		makeBox('edts', makeTable('elst', edits)),
		makeBox(
			'mdia',
			makeBox('mdhd', write32(0, 0, 0, samplesPerSecond, samples), write16(0x55c4, 0)),
			makeBox('hdlr', write32(0, 0), kind, write32(0, 0, 0), 'Sound\0'),
			makeBox(
				'minf',
				makeBox('smhd', write32(0, 0)),
				makeBox('dinf', makeBox('dref', write32(0, 1), source)),
				makeBox(
					'stbl',
					makeBox('stsd', write32(0, 1 + kinds.length), ...kinds, sound),
					makeTable('stts', lengths),
					makeTable('stsc', [...noChunks, ...perChunks]),
					makeBox('stsz', write32(0, sameSize, packets.length), writeNumbers(4, sizes), hidden),
					makeTable('stco', places.map((place) => [place])),
					// After a jump, a decoder begins 80 ms earlier.
					makeBox('sgpd', write32(0x1000000), 'roll', write32(2, 1), write16(0xfffc)),
					makeBox('sbgp', write32(0), 'roll', write32(1, packets.length, 1))
				)
			)
		)
	);
}

export const makeOpus = (options) => writeSong(describeSong(options));

/** The stems of a song this long, each in a track of its own. */
export const makeStems = ({ count = 3, ...options } = {}) =>
	writeTracks(Array.from({ length: count }, (_, stem) => describeSong({ packetBytes: 200 + 40 * stem, ...options })));
