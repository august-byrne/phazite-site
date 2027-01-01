// SPDX-License-Identifier: AGPL-3.0-or-later
// Which files are Opus, and how long their sound is.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { measureSound, NotOpus } from '../src/opus.ts';
import { describeSong, makeBox, makeOpus, makePacket, makeStems, writeSong, writeTracks } from './mp4.js';

/** Measures the tracks of a file as the server does. `reads` gets each part that it asks for. */
function measureTracks(file, count, chances = [0.5], reads = []) {
	const read = async (start, end) => {
		assert.ok(start >= 0 && start < end && end <= file.length, `There is nothing from ${start} to ${end}.`);
		reads.push({ start, end });
		return new Uint8Array(file.subarray(start, end));
	};
	return measureSound(read, file.length, chances, count);
}

/** The same for a file with one. */
async function measure(file, chances, reads) {
	const [seconds, ...others] = await measureTracks(file, undefined, chances, reads);
	assert.equal(others.length, 0);
	return seconds;
}

/** The file of a song that `change` was at. */
function make(change, options) {
	const song = describeSong(options);
	return writeSong({ ...song, ...change(song) });
}

/** A file in which a number of 32 bits is another one, so many bytes into the box of this name. */
function poke(name, at, value, file = makeOpus()) {
	const place = file.indexOf(name, 0, 'latin1') + 4 + at;
	file.writeUInt32BE(typeof value === 'function' ? value(file.readUInt32BE(place)) : value, place);
	return file;
}
/** A file in which a box has another name. */
const rename = (name, other) => poke(name, -4, Buffer.from(other).readUInt32BE());

const noise = (bytes) => Buffer.from(Array.from({ length: bytes }, (_, index) => (index * 7919) % 251));
const long = { seconds: 200 };

describe('a file of Opus', () => {
	for (const seconds of [0.02, 0.5, 2, 30.25, 200, 700])
		test(`of ${seconds} seconds is that long`, async () => {
			for (const chances of [[], [0], [0.3, 0.7], [0.9999, 0.9999]])
				assert.equal(await measure(makeOpus({ seconds }), chances), seconds);
		});

	test('is looked at where it starts, where it ends, and at places between', async () => {
		const file = makeOpus(long);
		const reads = [];
		await measure(file, [0.75, 0.25, 0.25, 0.5], reads);
		const [front, ...pieces] = reads;
		assert.deepEqual(front, { start: 0, end: 64 * 1024 });
		// A second is in each, but for the last one, which has what is left.
		const start = file.indexOf('mdat') + 4;
		const second = 50 * 640;
		const seconds = [0, 50, 100, 150].map((at) => ({ start: start + at * second, end: start + (at + 1) * second }));
		assert.deepEqual(pieces, [...seconds, { start: start + 200 * second, end: file.length }]);
	});

	test('is looked at where most of it is, with its packets’ sizes', async () => {
		// Each chunk's packets, and how many bytes each of them has.
		const chunks = [...Array(500).fill([1, 3]), [40, 1000], [10_000, 1], ...Array(500).fill([1, 3])];
		const packets = chunks.flatMap(([count, bytes]) => Array(count).fill(makePacket(bytes)));
		const counts = chunks.map(([count]) => count);
		const edits = [[960 * packets.length - 312, 312, 0x10000]];
		const file = make(() => ({ packets, counts, lengths: [[packets.length, 960]], edits }));
		const getLengths = async (...chances) => {
			const reads = [];
			await measure(file, chances, reads);
			return reads.map(({ start, end }) => end - start).slice(1);
		};
		// The 500 chunks before and after take 7 bytes each, the large ones 40,160 and 50,000.
		assert.deepEqual(await getLengths(0.02), [3, 3, 3]);
		assert.deepEqual(await getLengths(0.05, 0.4), [3, 40_000, 3]);
		assert.deepEqual(await getLengths(0.5, 0.9), [3, 10_000, 3]);
		assert.deepEqual(await getLengths(0.98), [3, 3, 3]);
	});

	test('can be three hours long', async () => {
		assert.equal(await measure(makeOpus({ seconds: 3 * 60 * 60, packetBytes: 3 })), 3 * 60 * 60);
	});

	test('can be mono', async () => {
		assert.equal(await measure(make(({ head }) => ({ head: { ...head, channels: 1 } }))), 2);
	});

	test('can have packets of any size, or all of one', async () => {
		const packets = Array.from({ length: 101 }, (_, index) => makePacket(2 + ((index * 97) % 1200), index));
		// As large as they get.
		packets[7] = makePacket(1277);
		assert.equal(await measure(make(() => ({ packets }))), 2);
		assert.equal(await measure(make(() => ({ sameSize: 640 }))), 2);
	});

	test('can have its packets in chunks of any size', async () => {
		for (const perChunk of [1, 7, 101, 500]) assert.equal(await measure(make(() => ({ perChunk }))), 2);
	});

	test('can be as ffmpeg writes it', async () => {
		const file = make(() => ({
			inside: [makeBox('udta', makeBox('meta', noise(82)))],
			between: [makeBox('free')],
		}));
		// Its times are thousandths of a second.
		poke('mvhd', 12, 1000, file);
		poke('elst', 8, 2000, file);
		assert.equal(await measure(file), 2);
	});

	test('can have packets of every length there is', async () => {
		const lengths = [480, 960, 1920, 2880, 480, 960, 1920, 2880, 480, 960, 1920, 2880, 480, 960, 480, 960]
			.concat(Array(4).fill([120, 240, 480, 960]).flat())
			.map((samples, kind) => ({ first: kind << 3, samples }));
		for (const { first, samples } of lengths)
			for (const [code, frames, second] of [
				[0, 1, 9],
				[1, 2, 9],
				[2, 2, 9],
				[3, 2, 2],
			]) {
				const packet = Buffer.from([first | code, second, 1, 1]);
				const length = samples * frames;
				const file = make(({ head }) => ({
					packets: [packet, packet, packet],
					lengths: [[3, length]],
					head: { ...head, skipped: 0 },
					edits: [[3 * length, 0, 0x10000]],
				}));
				assert.equal(await measure(file), (3 * length) / 48_000);
			}
	});
});

describe('a file with stems', () => {
	const getChunk = (file, track, chunk) => {
		let at = 0;
		for (let count = 0; count <= track; count += 1) at = file.indexOf('stco', at) + 4;
		return file.readUInt32BE(at + 8 + 4 * chunk);
	};

	test('says how long each of them is', async () => {
		assert.deepEqual(await measureTracks(makeStems({ seconds: 30.25, count: 5 }), 5), Array(5).fill(30.25));
		assert.deepEqual(await measureTracks(makeStems({ count: 1 }), 1), [2]);
		const unlike = [2, 3.5, 1].map((seconds) => describeSong({ seconds }));
		assert.deepEqual(await measureTracks(writeTracks(unlike), 3), [2, 3.5, 1]);
	});

	test('is looked at where each of them starts, in one part, where the file ends, and at places between', async () => {
		const file = makeStems({ seconds: 200, count: 4 });
		const reads = [];
		await measureTracks(file, 4, [0.5], reads);
		// The index is longer than what is read first, so it is read whole.
		const pieces = reads.slice(2);
		assert.equal(pieces.length, 3);
		assert.deepEqual(pieces[0], { start: getChunk(file, 0, 0), end: getChunk(file, 0, 1) });
		assert.deepEqual(pieces[1], { start: getChunk(file, 0, 100), end: getChunk(file, 1, 100) });
		assert.deepEqual(pieces[2], { start: getChunk(file, 3, 200), end: file.length });
	});

	test('is read in parts that are no larger than a chunk may be', async () => {
		const file = makeStems({ seconds: 60, count: 32, packetBytes: 1277, perChunk: 50 });
		const reads = [];
		await measureTracks(file, 32, [], reads);
		assert.ok(reads.length < 8 && reads.every(({ start, end }) => end - start <= 1024 * 1024), JSON.stringify(reads));
	});

	test('has the tracks that were announced', async () => {
		await assert.rejects(measureTracks(makeStems({ count: 3 }), 2), /has 3 tracks, not 2/);
		await assert.rejects(measureTracks(makeStems({ count: 3 }), 4), /has 3 tracks, not 4/);
		await assert.rejects(measureTracks(makeOpus(), 2), /has 1 tracks, not 2/);
	});

	test('has something else in none of them', async () => {
		// Where each begins it is always looked at.
		for (const track of [0, 1, 2]) {
			const file = makeStems({ seconds: 200 });
			noise(3000).copy(file, getChunk(file, track, 0));
			await assert.rejects(measureTracks(file, 3, []), NotOpus);
		}
		const songs = [describeSong(), { ...describeSong(), codec: 'mp4a' }];
		await assert.rejects(measureTracks(writeTracks(songs), 2), /not Opus/);
	});

	test('has their sound in turn, as a player reads a moment of all of them at once', async () => {
		const songs = (seconds) => [1, 2].map(() => describeSong({ seconds }));
		assert.deepEqual(await measureTracks(writeTracks(songs(10), { areApart: true }), 2), [10, 10]);
		await assert.rejects(measureTracks(writeTracks(songs(12), { areApart: true }), 2), /too far from one another/);
	});

	test('has no more chunks and packets than a player can keep in mind, in all tracks together', async () => {
		const songs = (seconds) => ({ count: 32, seconds, packetBytes: 3 });
		assert.equal((await measureTracks(makeStems(songs(374)), 32))[31], 374);
		await assert.rejects(measureTracks(makeStems(songs(375)), 32), /too many chunks/);
		// Nobody has the server read more of them than that: the last of these isn't looked at.
		const many = describeSong({ seconds: 140, packetBytes: 3, perChunk: 1 });
		await assert.rejects(measureTracks(writeTracks([many, many, { ...many, codec: 'mp4a' }]), 3), /too many chunks/);
		// Of packets that all have one size there can be any number without a longer index.
		const packets = Array(350_000).fill(makePacket(3));
		const [lengths, samples] = [[[packets.length, 960]], packets.length * 960 - 312];
		const silence = describeSong({ packets, lengths, edits: [[samples, 312, 0x10000]], perChunk: 40_000, sameSize: 3 });
		const seconds = samples / 48_000;
		assert.deepEqual(await measureTracks(writeTracks([silence, silence]), 2), [seconds, seconds]);
		await assert.rejects(measureTracks(writeTracks([silence, silence, silence]), 3), /too many packets/);
	});

	test('has nothing between them, and each of them once', async () => {
		const file = makeStems();
		const second = file.indexOf('stco', file.indexOf('stco') + 4) + 12;
		const place = file.readUInt32BE(second);
		// Both tracks say that this chunk is theirs.
		file.writeUInt32BE(getChunk(file, 0, 0), second);
		await assert.rejects(measureTracks(file, 3), /where they should be/);
		file.writeUInt32BE(place + 1, second);
		await assert.rejects(measureTracks(file, 3), NotOpus);
	});
});

describe('refused is', () => {
	/** Each with a part of what the server says of it. */
	const files = [
		['a few letters', 'is cut off', () => Buffer.from('ftyp')],
		['a page of HTML', 'not an MP4 file', () => Buffer.from('<!doctype html><script>alert(1)</script>')],
		['noise', 'not an MP4 file', () => noise(3_000_000)],
		['Opus in an Ogg file', 'not an MP4 file', () => Buffer.concat([Buffer.from('OggS\0\x02'), noise(5000)])],
		['something before the start', 'not an MP4 file', () => Buffer.concat([noise(10), makeOpus()])],
		['a file that does not say what it is', 'not an MP4 file', () => rename('ftyp', 'free')],
		['another kind of sound', 'not Opus', () => make(() => ({ codec: 'mp4a' }))],
		['Opus and another kind of sound', 'not Opus', () => make(() => ({ kinds: [makeBox('mp4a', noise(28))] }))],
		['a film', 'other than sound', () => make(() => ({ kind: 'vide' }))],
		[
			'sound in another file',
			'in another file',
			() => make(() => ({ source: makeBox('url ', Buffer.alloc(4), 'https://example.com/song.m4a\0') })),
		],
		[
			'sound that is in another file too',
			'in another file',
			() => make(({ source }) => ({ source: Buffer.concat([source, makeBox('urn ', Buffer.alloc(4), 'song\0')]) })),
		],

		['a file cut short', 'more in it than one sound', () => makeOpus().subarray(0, -10)],
		['a file cut off in its index', 'is cut off', () => makeOpus().subarray(0, 500)],
		['a file cut off after its index', 'is cut off', () => makeOpus().subarray(0, makeOpus().indexOf('mdat') - 6)],
		['something after the end', 'more in it than one sound', () => Buffer.concat([makeOpus(), noise(100)])],
		['another file after the end', 'more in it than one sound', () => Buffer.concat([makeOpus(), makeOpus()])],
		['something before the sound', 'more in it than one sound', () => make(() => ({ between: [makeBox('free', 'x')] }))],
		['sound under another name', 'more in it than one sound', () => rename('mdat', 'skip')],
		[
			'the sound before the index',
			'does not come first',
			() => {
				const file = makeOpus();
				const [index, sound] = [file.indexOf('moov') - 4, file.indexOf('mdat') - 4];
				return Buffer.concat([file.subarray(0, index), file.subarray(sound), file.subarray(index, sound)]);
			},
		],

		['an index longer than any song’s', 'too long', () => make(() => ({ inside: [makeBox('udta', noise(4.2e6))] }))],
		['something else in the index', 'something else', () => make(() => ({ inside: [makeBox('udta', noise(5000))] }))],
		['something else where the file says what it is', 'something else', () => make(() => ({ brands: noise(5000) }))],
		[
			'boxes without end',
			'something else',
			() => make(() => ({ inside: Array.from({ length: 100 }, (_, box) => makeBox(`${1000 + box}`)) })),
		],
		['something behind the sizes', 'size of each packet', () => make(() => ({ hidden: noise(5000) }))],
		['a table of another size', 'another size', () => poke('stco', 4, 2)],
		['an index without a song', 'has 0 tracks', () => rename('trak', 'free')],
		['an index without sizes', 'no "stsz"', () => rename('stsz', 'free')],
		['two songs', 'has 2 tracks', () => make(() => ({ inside: [makeBox('trak')] }))],
		['two heads', 'a box twice', () => make(() => ({ inside: [makeBox('mvhd', Buffer.alloc(100))] }))],
		['a box without a size', 'has no size', () => poke('mdia', -8, 0)],
		['a box larger than the one it is in', 'A box is cut off', () => poke('minf', -8, (size) => size + 1)],
		['a box larger than the file', 'A box is cut off', () => poke('minf', -8, 0x7fffffff)],

		['surround sound', 'mono or stereo', () => make(({ head }) => ({ head: { ...head, channels: 3 } }))],
		['sound of no channels', 'mono or stereo', () => make(({ head }) => ({ head: { ...head, channels: 0 } }))],
		['sound in several streams', 'mono or stereo', () => make(({ head }) => ({ head: { ...head, mapping: 1 } }))],
		['a head from the future', 'mono or stereo', () => make(({ head }) => ({ head: { ...head, version: 1 } }))],
		['sound that is skipped whole', 'no sound', () => makeOpus({ seconds: 0, skipped: 3840 })],

		['times that are not samples', 'in samples', () => make(() => ({ samplesPerSecond: 44_100 }))],
		['no time at all', 'somewhere else', () => poke('mvhd', 12, 0)],
		['a start somewhere else', 'somewhere else', () => poke('elst', 12, 0)],
		['an end somewhere else', 'somewhere else', () => poke('elst', 8, 48_000)],
		['another speed', 'somewhere else', () => poke('elst', 16, 0x20000)],
		['a song in two parts', 'somewhere else', () => make(({ edits }) => ({ edits: [...edits, ...edits] }))],

		['more lengths than packets', 'as long as one another', () => make(() => withLengths([101, 960], [1, 312]))],
		['more last lengths than packets', 'as long as one another', () => make(() => withLengths([100, 960], [2, 312]))],
		['fewer lengths than packets', 'as long as one another', () => make(() => withLengths([100, 960]))],
		['no lengths', 'is cut off', () => make(() => ({ lengths: [] }))],
		['packets of many lengths', 'as long as one another', () => make(() => withLengths([50, 960], [50, 960], [1, 312]))],
		['less time than sound', 'as long as the index says', () => make(() => withLengths([100, 480], [1, 312]))],
		['more time than sound at the end', 'as long as the index says', () => make(() => withLengths([100, 960], [1, 961]))],
		['fewer sizes than packets', 'size of each packet', () => poke('stsz', 8, 100)],
		['a size that is not the packet’s', 'as long as the index says', () => poke('stsz', 12, 641)],

		['a first chunk somewhere else', 'with the first chunk', () => poke('stco', 8, (place) => place + 1)],
		['no chunks', 'no sound', () => make(() => ({ packets: [], lengths: [[0, 960]], edits: [[0, 312, 0x10000]] }))],
		[
			'chunks in another order',
			'where they should be',
			() => {
				const file = makeOpus(long);
				const places = file.indexOf('stco') + 12;
				const [second, third] = [file.readUInt32BE(places + 4), file.readUInt32BE(places + 8)];
				file.writeUInt32BE(third, places + 4);
				file.writeUInt32BE(second, places + 8);
				return file;
			},
		],
		[
			'something between two chunks',
			'between the packets',
			() => {
				const file = makeOpus();
				const second = file.readUInt32BE(file.indexOf('stco') + 16);
				const longer = Buffer.concat([file.subarray(0, second), noise(100), file.subarray(second)]);
				poke('mdat', -8, (size) => size + 100, longer);
				for (const at of [12, 16]) poke('stco', at, (place) => place + 100, longer);
				return longer;
			},
		],
		['a chunk longer than any song’s', 'where they should be', () => make(() => ({ perChunk: 2000 }), long)],
		['too many chunks', 'too many chunks', () => make(() => ({ perChunk: 1 }), { seconds: 260, packetBytes: 3 })],
		[
			'a chunk of too many packets',
			'too many packets',
			() => make(() => ({ perChunk: 60_000 }), { seconds: 1201, packetBytes: 3 }),
		],
		['chunks that begin with the second', 'not in order', () => poke('stsc', 8, 2)],
		['rows that lead to no chunk', 'not in order', () => make(() => ({ noChunks: [[1, 7, 1], [1, 7, 1]] }))],
		['chunks that there are not', 'where they should be', () => poke('stsc', 20, 5)],
		['chunks of another sound', 'not in order', () => poke('stsc', 16, 2)],

		['a packet larger than Opus has', 'larger than Opus has', () => makeOpus({ packetBytes: 1278 })],
		[
			'a packet that ends before it says how many frames it has',
			'larger than Opus has',
			() => {
				// The next one starts as if it said so.
				const packets = [Buffer.from([0xff]), ...Array(2).fill(Buffer.from([0x01, 9, 9]))];
				return make(() => ({ packets, lengths: [[3, 960]], edits: [[3 * 960 - 312, 312, 0x10000]] }));
			},
		],
		['an empty packet', 'A packet is empty', () => make(({ packets }) => ({ packets: packets.with(5, Buffer.alloc(0)) }))],
		[
			'packets longer than Opus has',
			'too much sound',
			() => {
				// Seven times 20 ms.
				const packets = Array(3).fill(Buffer.from([0xff, 7, 1]));
				const edits = [[3 * 7 * 960 - 312, 312, 0x10000]];
				return make(() => ({ packets, lengths: [[3, 7 * 960]], edits }));
			},
		],
	];

	/** What the index says of 101 packets: so many have so many samples, and the song is all of it that isn't skipped. */
	function withLengths(...lengths) {
		const [usual, last] = [lengths[0][1], lengths.at(-1)[1]];
		return { lengths, edits: [[100 * usual + last - 312, 312, 0x10000]] };
	}

	for (const [what, reason, makeFile] of files)
		test(what, async () => {
			const file = makeFile();
			for (const chances of [[], [0.2], [0.5, 0.8]])
				await assert.rejects(measure(file, chances), (error) => {
					assert.ok(error instanceof NotOpus, String(error.stack));
					assert.match(error.message, new RegExp(reason));
					return true;
				});
		});

	// This is found out only where the server looks at the sound.
	test('a song with something else in the middle', async () => {
		const file = makeOpus(long);
		noise(400_000).copy(file, file.length / 2 - 200_000);
		await assert.rejects(measure(file, [0.1, 0.5]), NotOpus);
		assert.equal(await measure(file, [0.1, 0.9]), 200);
	});
});

describe('looking at a file takes a few milliseconds', () => {
	/** Calls something, and checks how much of the processor's time that takes: not the clock's, nor that of other threads. */
	async function checkTime(act) {
		const start = process.threadCpuUsage();
		const result = await act();
		const { user, system } = process.threadCpuUsage(start);
		assert.ok(user + system < 50_000, `It takes ${(user + system) / 1000} ms.`);
		return result;
	}
	const places = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];

	test('if it is a large one', async () => {
		const file = makeOpus({ seconds: 2800 });
		assert.ok(file.length > 89_000_000);
		assert.equal(await checkTime(() => measure(file, places)), 2800);
	});

	test('if it has as many stems as there may be', async () => {
		const file = makeStems({ seconds: 370, count: 32, packetBytes: 160 });
		assert.ok(file.length > 90_000_000 && file.length < 100_000_000);
		assert.deepEqual(await checkTime(() => measureTracks(file, 32, places)), Array(32).fill(370));
	});
});
