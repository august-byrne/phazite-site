// SPDX-License-Identifier: AGPL-3.0-or-later
// Whoever asks may be gone before the answer, as when a network breaks off: nothing is half made then either, and what
// arrived whole counts.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beginToAsk, make, makeKey, makeSong, send, startAlone, until } from './share.js';

const { env, makePerson, url } = await startAlone('test/broken.js');
const pause = (time) => new Promise((go) => setTimeout(go, time));

const getFiles = async (link) => (await env.SONGS.list()).objects.filter(({ key }) => key.includes(link.id));
const opens = async (link) => (await makePerson()('GET', `/s/${link.id}`)).status === 200;

test('a place that is taken for a link has its link, whenever whoever asks for it hangs up', async () => {
	const key = makeKey();
	const ask = makePerson({ key });
	const body = Buffer.from(JSON.stringify(makeSong().body));
	await Promise.all(
		Array.from({ length: 12 }, async (_, time) => {
			const socket = await beginToAsk(key, 'POST', new URL('/api/v1/links', url), body);
			await pause(10 * time);
			socket.resetAndDestroy();
		})
	);
	await pause(500);
	const { links } = await (await ask('GET', '/api/v1/links')).json();
	assert.ok(links.length > 0);
	for (const { id } of links) assert.equal((await ask('GET', `/api/v1/links/${id}`)).status, 200);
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
