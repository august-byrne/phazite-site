// SPDX-License-Identifier: AGPL-3.0-or-later
// Whoever asks may be gone before the answer, as when a network breaks off: nothing is half made then either, and what
// arrived whole counts.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { beginToAsk, make, makeKey, makeSong, send, startAlone, until } from './share.js';

const { env, makePerson, url } = await startAlone('test/broken.js');
const pause = (time) => new Promise((go) => setTimeout(go, time));

const getFiles = async (link) => (await env.SONGS.list()).objects.filter(({ key }) => key.includes(link.id));
const opens = async (link) => (await makePerson()('GET', `/s/${link.id}`)).status === 200;

/** Asks for a link or a mix, and hangs up so many milliseconds later. */
const hangUpAfter = async (time, key, path) => {
	const socket = await beginToAsk(key, 'POST', new URL(path, url), Buffer.from(JSON.stringify(makeSong().body)));
	await pause(time);
	socket.resetAndDestroy();
};
const hangUpSoonerAndLater = (key, path) =>
	Promise.all(Array.from({ length: 12 }, (_, time) => hangUpAfter(10 * time, key, path)));
/** Until one was made: a busy computer may have got to none of those before. */
const hangUpUntil = async (isMade, key, path) => {
	for (let time = 200; !(await isMade()); time *= 2) {
		assert.ok(time < 10_000, 'None was made.');
		await hangUpAfter(time, key, path);
		await pause(500);
	}
};

test('a place that is taken for a link has its link, whenever whoever asks for it hangs up', async () => {
	const key = makeKey();
	const ask = makePerson({ key });
	const getLinks = async () => (await (await ask('GET', '/api/v1/links')).json()).links;
	await hangUpSoonerAndLater(key, '/api/v1/links');
	await pause(500);
	await hangUpUntil(async () => (await getLinks()).length > 0, key, '/api/v1/links');
	for (const { id } of await getLinks()) assert.equal((await ask('GET', `/api/v1/links/${id}`)).status, 200);
});

test('a new mix has its place whenever whoever asks for it hangs up, and no other has one', async () => {
	const key = makeKey();
	const ask = makePerson({ key });
	const song = makeSong();
	const link = await make(ask, song);
	await send(ask, link, song.file);
	const mixes = `/api/v1/links/${link.id}/mixes`;
	await hangUpSoonerAndLater(key, mixes);
	const getMixes = async () => (await (await ask('GET', `/api/v1/links/${link.id}`)).json()).mixes;
	// While that goes on, the first is heard, and one at most waits for its sound.
	for (let time = 0; time < 10; ++time) {
		const isReady = (await getMixes()).map(({ isReady }) => isReady);
		assert.deepEqual(isReady, isReady.length === 1 ? [true] : [false, true]);
		await pause(50);
	}
	await hangUpUntil(async () => (await getMixes()).length > 1, key, mixes);
	// It comes after all of those.
	const more = await make(ask, song, link);
	assert.ok(more.mix > 2, `${more.mix}`);
	assert.equal((await send(ask, more, song.file)).status, 200);
	assert.deepEqual((await getMixes()).map(({ number }) => number), [more.mix, 1]);
	const owner = createHash('sha256').update(key).digest('hex');
	const booked = await env.DESK.getByName('desk').list(owner);
	assert.deepEqual(booked.map(({ number }) => number), [more.mix, 1]);
	assert.equal((await getFiles(link)).length, 2);
});

test('a sound that broke off on its way can be sent again', async () => {
	const key = makeKey();
	const ask = makePerson({ key });
	const song = makeSong({ seconds: 60 });
	const link = await make(ask, song);
	const socket = await beginToAsk(key, 'PUT', link.upload.url, song.file, { bytes: song.file.length / 2 });
	await pause(200);
	socket.resetAndDestroy();
	await pause(200);
	assert.equal(await opens(link), false);
	assert.deepEqual(await getFiles(link), []);
	assert.equal((await send(ask, link, song.file)).status, 200);
	assert.ok(await opens(link));
});

test('a sound that arrived counts, though whoever sent it hung up before the answer', async () => {
	const key = makeKey();
	const song = makeSong({ seconds: 60 });
	const link = await make(makePerson({ key }), song);
	await env.SONGS.put('broken', '');
	const socket = await beginToAsk(key, 'PUT', link.upload.url, song.file);
	await until(async () => (await getFiles(link)).length === 1, 'the sound is stored');
	socket.resetAndDestroy();
	await until(() => opens(link), 'the link opens');
	await env.SONGS.delete('broken');
});

test('a sound that comes to a link that is over is deleted, though whoever sent it hung up', async () => {
	const key = makeKey();
	const ask = makePerson({ key });
	const song = makeSong({ seconds: 60 });
	const link = await make(ask, song);
	const half = song.file.length / 2;
	const socket = await beginToAsk(key, 'PUT', link.upload.url, song.file, { bytes: half });
	await pause(200);
	await env.SONGS.put('broken', '');
	assert.equal((await ask('DELETE', `/api/v1/links/${link.id}`)).status, 503);
	socket.write(song.file.subarray(half));
	await until(async () => (await getFiles(link)).length === 1, 'the sound is stored');
	socket.resetAndDestroy();
	await until(async () => (await getFiles(link)).length === 0, 'the sound is gone');
	await env.SONGS.delete('broken');
});
