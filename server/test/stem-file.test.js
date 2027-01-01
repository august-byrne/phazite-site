// SPDX-License-Identifier: AGPL-3.0-or-later
// The file with a mix's stems as the listening page reads it (src/listen/stem-file.ts): its index, and that the sound of
// what is about to be heard comes in time, with few requests, whatever goes wrong on the way.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { findPacket, leadIn, readIndex, StemFile } from '../../src/listen/stem-file.ts';
import { describeSong, makePacket, makeStems, writeTracks } from './mp4.js';

const blockSize = 64 * 1024;

/** Files by their addresses, sent as the sharing server sends them. */
const files = new Map();
/** What was asked for of each, in blocks: [first, last]. */
const asked = new Map();
/** What else is to be answered, the next time it is asked for: nothing at all, a status, a part of what was asked for, or
after how many bytes the line is cut, or falls silent. */
const troubles = new Map();
/** How many answers were broken off by who asked for them. */
let left = 0;
let server;
let address;

before(async () => {
	server = createServer(answer).listen(0);
	await new Promise((resolve) => server.once('listening', resolve));
	address = `http://localhost:${server.address().port}`;
});
after(() => {
	server.closeAllConnections();
	server.close();
});

function answer(request, response) {
	const file = files.get(request.url);
	const [start, last] = request.headers.range.match(/\d+/g).map(Number);
	asked.get(request.url).push([start / blockSize, Math.floor(last / blockSize)]);
	const trouble = troubles.get(request.url)?.shift() ?? {};
	if (trouble.isSilent) return response.on('close', () => (left += 1));
	if (trouble.status) return response.writeHead(trouble.status).end('Something else');
	const end = Math.min(last + 1, file.length, start + (trouble.partOnly ?? Infinity));
	const headers = { 'Content-Range': `bytes ${start}-${end - 1}/${file.length}`, 'Content-Length': end - start };
	response.writeHead(206, headers);
	if (trouble.cutAfter === undefined) return response.end(file.subarray(start, end));
	response.write(file.subarray(start, start + trouble.cutAfter), () => {
		if (!trouble.holds) setTimeout(() => request.socket.destroy(), 20);
	});
	if (trouble.holds) response.on('close', () => (left += 1));
}

let made = 0;
/** Has a file there, and opens it as the page does. */
function open(file, { count = 3, seconds, trouble = [] } = {}) {
	const url = `/${++made}-stems.m4a`;
	files.set(url, file);
	asked.set(url, []);
	troubles.set(url, trouble);
	return { stems: new StemFile(address + url, count, seconds), requests: asked.get(url) };
}

/** The real ones, for where a test has a clock of its own. */
const { setTimeout: later, clearTimeout: forget } = globalThis;

/** Waits until something is so, looked at each time that there is more of the file. */
function until(stems, isSo) {
	return new Promise((resolve, reject) => {
		const limit = later(() => reject(new Error('Waited in vain.')), 20_000);
		stems.onChange = () => {
			if (!isSo()) return;
			forget(limit);
			resolve();
		};
		stems.onChange();
	});
}

const turn = () => new Promise((resolve) => setImmediate(resolve));
const pause = (milliseconds) => new Promise((resolve) => later(resolve, milliseconds));

/** Waits until so many answers were broken off, or until that takes too long. */
async function untilLeft(count) {
	for (let tries = 0; left < count && tries < 1000; tries += 1) await pause(10);
	assert.equal(left, count);
}

/** The blocks that were asked for, each as often as it was. */
const listBlocks = (requests) =>
	requests.flatMap(([first, last]) => Array.from({ length: last - first + 1 }, (_, index) => first + index));
/** How many of them were asked for again. */
const countRepeats = (requests) => listBlocks(requests).length - new Set(listBlocks(requests)).size;

/** Whether all packets that a listener hears between two moments, in seconds, are as they were made. */
function checkSound(stems, songs, from, to) {
	assert.ok(stems.has(from, to));
	stems.tracks.forEach((track, stem) => {
		const last = findPacket(track, to);
		for (let packet = findPacket(track, from - leadIn); packet <= last; packet += 1) {
			const bytes = stems.read(track, packet);
			assert.ok(bytes && songs[stem].packets[packet].equals(bytes), `packet ${packet} of stem ${stem}`);
		}
	});
}

const describeStems = (count, options) =>
	Array.from({ length: count }, (_, stem) => describeSong({ packetBytes: 200 + 40 * stem, ...options }));

describe('its index', () => {
	test('says where each packet of each stem is, and what is not the song’s', () => {
		const songs = describeStems(3, { seconds: 5.5, skipped: 312 });
		const file = writeTracks(songs);
		const tracks = readIndex(file);
		assert.equal(tracks.length, 3);
		tracks.forEach((track, stem) => {
			const { packets } = songs[stem];
			assert.deepEqual([track.skipped, track.packetLength, track.starts.length], [312, 960, packets.length]);
			assert.ok(
				packets.every((packet, index) => {
					const start = track.starts[index];
					return packet.equals(file.subarray(start, start + track.sizes[index]));
				})
			);
		});
	});

	test('may have chunks of many lengths, and one size for all packets of a stem', () => {
		const songs = describeStems(2, { seconds: 4 });
		// 4 s and 312 samples are 201 packets.
		songs[0].counts = [10, 50, 50, 7, 7, 77];
		songs[1].sameSize = 240;
		const file = writeTracks(songs);
		const tracks = readIndex(file);
		tracks.forEach((track, stem) =>
			songs[stem].packets.forEach((packet, index) =>
				assert.ok(packet.equals(file.subarray(track.starts[index], track.starts[index] + track.sizes[index])))
			)
		);
	});

	test('says how long it is where only a part of it is there', () => {
		const file = makeStems({ seconds: 20 });
		const needed = readIndex(file.subarray(0, 500));
		assert.ok(needed > 500 && needed < file.length);
		assert.equal(readIndex(file.subarray(0, needed)).length, 3);
	});

	test('says which packet has the sound of a moment', () => {
		const track = { skipped: 312, packetLength: 960, starts: new Uint32Array(1000) };
		const second = 48_000;
		const moments = [-1, 0, 647 / second, 648 / second, 1, (51 * 960 - 313) / second, (51 * 960 - 312) / second, 100];
		assert.deepEqual(
			moments.map((moment) => findPacket(track, moment + 0.1 / second)),
			[0, 0, 0, 1, 50, 50, 51, 999]
		);
	});

	test('is refused where it is none', () => {
		const file = makeStems();
		assert.throws(() => readIndex(new Uint8Array(100)));
		assert.throws(() => readIndex(Buffer.from(file.toString('latin1').replaceAll('Opus', 'mp4a'), 'latin1')));
		assert.throws(() => readIndex(Buffer.from(file.toString('latin1').replaceAll('stco', 'co64'), 'latin1')));
	});
});

describe('its sound', () => {
	test('is here before it is heard, all the way through the song, with few requests', async () => {
		const songs = describeStems(4, { seconds: 100, packetBytes: 400 });
		const { stems, requests } = open(writeTracks(songs), { count: 4, seconds: 100 });
		for (let now = 0; now < 100; now += 0.5) {
			stems.want(now);
			await until(stems, () => stems.has(now, now + 1));
			checkSound(stems, songs, now, now + 1);
		}
		// The index, and then 16, 32, 32 and 20 seconds.
		assert.ok(requests.length <= 6, JSON.stringify(requests));
		assert.equal(countRepeats(requests), 0);
		stems.close();
	});

	test('comes no sooner because the time of what is heard goes back a little now and then', async () => {
		const { stems, requests } = open(makeStems({ seconds: 100, packetBytes: 400 }), { seconds: 100 });
		for (let now = 0; now < 100; now += 0.5) {
			stems.want(now);
			stems.want(Math.max(now - 0.01, 0));
			await until(stems, () => stems.has(now, now + 1));
		}
		assert.ok(requests.length <= 6, JSON.stringify(requests));
		stems.close();
	});

	test('comes a little way ahead until the song plays', async () => {
		const { stems, requests } = open(makeStems({ seconds: 300, packetBytes: 400 }), { seconds: 300 });
		for (const [place, count] of [
			[0, 2],
			[100, 3],
			[200, 4],
		]) {
			stems.want(place, false);
			await until(stems, () => stems.has(place, place + 5));
			stems.want(place, false);
			await pause(200);
			assert.ok(!stems.has(place + 9, place + 10));
			assert.equal(requests.length, count);
		}
		stems.want(200);
		await until(stems, () => stems.has(200, 216));
		assert.equal(requests.length, 5);
		assert.equal(countRepeats(requests), 0);
		stems.close();
	});

	test('comes only as far ahead as is of use', async () => {
		const { stems, requests } = open(makeStems({ seconds: 300, packetBytes: 400 }), { seconds: 300 });
		stems.want(0);
		await until(stems, () => stems.has(0, 16));
		// The page says so ten times a second.
		for (let i = 0; i < 10; i += 1) stems.want(i / 10);
		await pause(200);
		assert.ok(!stems.has(20, 21));
		assert.equal(requests.length, 2);
		stems.want(2);
		await until(stems, () => stems.has(2, 48));
		await pause(200);
		assert.ok(!stems.has(52, 53));
		assert.equal(requests.length, 3);
		stems.want(34);
		await until(stems, () => stems.has(34, 80));
		await pause(200);
		assert.ok(!stems.has(84, 85));
		assert.equal(requests.length, 4);
		// After a jump, little at first.
		stems.want(200);
		await until(stems, () => stems.has(200, 216));
		await pause(200);
		assert.ok(!stems.has(220, 221));
		assert.equal(requests.length, 5);
		stems.close();
	});

	test('is asked for from where the listener goes, and what was on its way is broken off', async (t) => {
		// At once, and not because nothing more comes of it for a while.
		t.mock.timers.enable({ apis: ['setTimeout'] });
		const songs = describeStems(3, { seconds: 300, packetBytes: 500 });
		const { stems, requests } = open(writeTracks(songs), {
			seconds: 300,
			trouble: [{}, { cutAfter: 200_000, holds: true }],
		});
		stems.want(0);
		await until(stems, () => stems.has(0, 1));
		assert.ok(!stems.has(0, 16));
		stems.want(200);
		await until(stems, () => stems.has(200, 210));
		checkSound(stems, songs, 200, 210);
		assert.equal(requests.length, 3);
		// Back where it was, only what didn't come is asked for.
		stems.want(0);
		await until(stems, () => stems.has(0, 16));
		checkSound(stems, songs, 0, 16);
		assert.equal(requests.length, 4);
		assert.ok(requests[3][0] > requests[1][0]);
		assert.equal(requests[3][1], requests[1][1]);
		await untilLeft(1);
		// And nothing for what is all here.
		stems.want(201);
		stems.want(1);
		assert.equal(requests.length, 4);
		stems.close();
	});

	test('is asked for up to what is here already', async () => {
		const songs = describeStems(3, { seconds: 120, packetBytes: 500 });
		const { stems, requests } = open(writeTracks(songs), { seconds: 120 });
		for (const place of [0, 30, 20]) {
			stems.want(place);
			await until(stems, () => stems.has(place, place + 16));
			checkSound(stems, songs, place, place + 16);
		}
		assert.equal(requests.length, 4);
		assert.equal(requests[3][1], requests[2][0] - 1);
		stems.close();
	});

	test('is here only with what is decoded before it', async () => {
		const songs = describeStems(3, { seconds: 120, packetBytes: 500 });
		const { stems } = open(writeTracks(songs), { seconds: 120 });
		stems.want(60);
		await until(stems, () => stems.has(60, 61));
		// Back to the first moment whose own packets are all here.
		const isHere = (moment) => stems.tracks.every((track) => stems.read(track, findPacket(track, moment)));
		let moment = 60;
		while (isHere(moment - 0.02)) moment -= 0.02;
		assert.ok(moment < 60);
		assert.ok(!stems.has(moment, moment + 0.5));
		assert.ok(stems.has(60, 60.5));
		stems.close();
	});

	test('no longer comes, nor stays, once it is closed', async () => {
		const trouble = [{}, { cutAfter: 200_000, holds: true }];
		const { stems, requests } = open(makeStems({ seconds: 300, packetBytes: 500 }), { seconds: 300, trouble });
		const before = left;
		stems.want(0);
		await until(stems, () => stems.has(0, 1));
		let changes = 0;
		stems.onChange = () => (changes += 1);
		stems.close();
		assert.ok(!stems.has(0, 1));
		stems.want(200);
		await untilLeft(before + 1);
		await pause(100);
		assert.deepEqual([requests.length, changes], [2, 0]);
	});

	test('waits for its place until the index is here', async () => {
		const songs = describeStems(3, { seconds: 120 });
		const { stems, requests } = open(writeTracks(songs), { seconds: 120 });
		stems.want(60);
		assert.ok(!stems.has(60, 61));
		assert.equal(stems.read({ starts: [0], sizes: [10] }, 0), undefined);
		await until(stems, () => stems.has(60, 61));
		checkSound(stems, songs, 60, 61);
		assert.equal(requests.length, 2);
		stems.close();
	});

	test('comes too where the index is longer than was thought', async () => {
		const songs = describeStems(3, { seconds: 600 });
		const { stems } = open(writeTracks(songs), { count: 1, seconds: 10 });
		stems.want(0);
		await until(stems, () => stems.has(0, 2));
		checkSound(stems, songs, 0, 2);
		stems.close();
	});

	test('goes from the farthest on once there is much of it, and comes again', async () => {
		const seconds = 90;
		const songs = Array.from({ length: 20 }, (_, stem) => ({
			...describeSong({ seconds, packetBytes: 1 }),
			packets: Array.from({ length: Math.ceil((seconds * 48_000 + 312) / 960) }, (_, index) =>
				makePacket(1200, index + stem)
			),
		}));
		const { stems, requests } = open(writeTracks(songs), { count: 20, seconds });
		for (let now = 0; now < seconds; now += 5) {
			stems.want(now);
			await until(stems, () => stems.has(now, now + 6));
		}
		await until(stems, () => stems.has(seconds - 5, seconds));
		await pause(300);
		assert.ok(stems.has(60, 80));
		assert.ok(!stems.has(0, 1));
		assert.ok(requests.length <= 6, JSON.stringify(requests));
		stems.want(0);
		await until(stems, () => stems.has(0, 6));
		checkSound(stems, songs, 0, 6);
		stems.close();
	});

	test('stays while it is about to be heard, however much there is of it', async () => {
		for (const [song, moments] of [
			// As many stems as a link takes, at the rate that Phazite's have: 80 seconds are more than is kept.
			[{ count: 32, seconds: 90, packetBytes: 405 }, [0, 2, 34]],
			// At the highest rate that it takes, what is wanted at once is.
			[{ count: 16, seconds: 60, packetBytes: 1500 }, [0, 2]],
		]) {
			const { stems, requests } = open(makeStems(song), song);
			for (const now of moments) {
				stems.want(now);
				await until(stems, () => stems.has(now, now + (now === 0 ? 16 : 46)));
			}
			await pause(300);
			const last = moments.at(-1);
			assert.ok(stems.has(last, last + 46));
			assert.equal(requests.length, 1 + moments.length);
			assert.equal(countRepeats(requests), 0);
			stems.close();
		}
	});
});

describe('trouble on the way', () => {
	const seconds = 40;
	const songs = describeStems(3, { seconds, packetBytes: 500 });
	const file = writeTracks(songs);

	test('is got over: an answer that says so, and a line that is cut', async () => {
		const trouble = [{ status: 503 }, {}, { cutAfter: 150_000 }, { status: 429 }];
		const { stems, requests } = open(file, { seconds, trouble });
		stems.want(0);
		await until(stems, () => stems.has(0, 16));
		checkSound(stems, songs, 0, 16);
		assert.equal(requests.length, 5);
		// After the cut it goes on from there.
		assert.equal(requests[3][0], requests[2][0] + Math.floor(150_000 / blockSize));
		assert.equal(stems.hasFailed, false);
		stems.close();
	});

	test('is got over: an answer that stops on its way, and none at all', async (t) => {
		t.mock.timers.enable({ apis: ['setTimeout'] });
		const before = left;
		const trouble = [{ isSilent: true }, {}, { cutAfter: 200_000, holds: true }];
		const { stems, requests } = open(file, { seconds, trouble });
		/** Waits until so much was asked for, or until that takes too long. */
		const untilAsked = async (count) => {
			for (let tries = 0; requests.length < count && tries < 1000; tries += 1) await pause(5);
			assert.equal(requests.length, count);
		};
		stems.want(0);
		for (const [count, more] of [
			[1, () => until(stems, () => stems.has(0, 1))],
			[3, () => until(stems, () => stems.has(0, 16))],
		]) {
			await untilAsked(count);
			// Until all is here that comes.
			await pause(100);
			// There is sound at hand for longer.
			t.mock.timers.tick(9999);
			await pause(50);
			assert.equal(requests.length, count);
			t.mock.timers.tick(1);
			await untilLeft(before + (count + 1) / 2);
			// As after any other trouble, a moment later.
			await pause(50);
			t.mock.timers.tick(500);
			await more();
		}
		checkSound(stems, songs, 0, 16);
		assert.equal(requests.length, 4);
		assert.equal(requests[3][0], requests[2][0] + Math.floor(200_000 / blockSize));
		stems.close();
	});

	test('that stays is told of after six times', async (t) => {
		t.mock.timers.enable({ apis: ['setTimeout'] });
		const { fetch } = globalThis;
		let answers = 0;
		const ask = t.mock.method(globalThis, 'fetch', (...what) => fetch(...what).finally(() => (answers += 1)));
		const { stems } = open(file, { seconds, trouble: Array(6).fill({ status: 500 }) });
		let changes = 0;
		stems.onChange = () => (changes += 1);
		for (const [before, wait] of [500, 1000, 2000, 4000, 8000].entries()) {
			while (answers === before) await turn();
			await turn();
			// Not sooner, however often the song asks for more.
			t.mock.timers.tick(wait - 1);
			stems.want(0);
			assert.equal(ask.mock.callCount(), before + 1);
			assert.equal(stems.hasFailed, false);
			t.mock.timers.tick(1);
			assert.equal(ask.mock.callCount(), before + 2);
		}
		while (!stems.hasFailed) await turn();
		assert.equal(changes, 1);
		stems.close();
	});

	test('is forgotten once something came', async (t) => {
		t.mock.timers.enable({ apis: ['setTimeout'] });
		const { stems, requests } = open(file, { seconds, trouble: [{}, ...Array(8).fill({ cutAfter: 70_000 })] });
		stems.want(0);
		while (!stems.has(0, 16) && !stems.hasFailed) {
			t.mock.timers.tick(100);
			await pause(1);
		}
		assert.equal(stems.hasFailed, false);
		assert.equal(requests.length, 10);
		stems.close();
	});

	test('is no reason to hurry: an answer with less than a block', async () => {
		const { stems, requests } = open(file, { seconds, trouble: Array(1000).fill({ partOnly: 1000 }) });
		await pause(300);
		assert.ok(requests.length < 4, `${requests.length}`);
		stems.close();
	});

	for (const [what, status] of [
		['is gone', 404],
		['is gone for good', 410],
		['is only sent whole', 200],
	])
		test(`is told of at once where the file ${what}`, async () => {
			const { stems, requests } = open(file, { seconds, trouble: [{ status }] });
			await until(stems, () => stems.hasFailed);
			assert.equal(requests.length, 1);
			stems.close();
		});

	test('is told of at once where the file is another', async () => {
		const { stems, requests } = open(Buffer.alloc(300_000, 7), { seconds });
		await until(stems, () => stems.hasFailed);
		assert.equal(requests.length, 1);
		stems.close();
	});
});
