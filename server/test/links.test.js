// SPDX-License-Identifier: AGPL-3.0-or-later
// Links as Phazite makes them: a song's sound arrives, whatever goes wrong on the way, and goes again with its link.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { makeOpus } from './mp4.js';
import { beginToAsk, make, makeKey, makeSong, send, startServer, until } from './share.js';

const server = await startServer();
const { askDesk, getFiles, getTables, makePerson, share } = server;

const getReason = async (response) => (await response.json()).error;
const day = 24 * 60 * 60_000;

test('a song is shared, heard, listed and taken down', async () => {
	const ask = makePerson();
	const song = makeSong();
	const before = Date.now();
	const link = await make(ask, song);
	assert.match(link.id, /^[A-Za-z0-9]{16}$/);
	assert.equal(link.page, `${server.url.origin}/s/${link.id}`);
	assert.ok(link.ends >= before + 30 * day && link.ends <= Date.now() + 30 * day);

	// Nobody opens it before its sound is there.
	const stranger = makePerson({ key: null });
	for (const address of ['', '/1.m4a', '/report'])
		assert.equal((await stranger('GET', `/s/${link.id}${address}`)).status, 404);
	for (const address of ['notes', 'song'])
		assert.equal((await stranger('GET', `/api/v1/links/${link.id}/${address}`)).status, 404);
	const { title, version, sound } = song.body;
	const { upload, ...told } = link;
	const { mix, ...place } = told;
	assert.equal(mix, 1);
	const [{ made }] = await askDesk('SELECT made FROM mixes WHERE link = ?', link.id);
	assert.ok(made >= before && made <= Date.now());
	const tell = (isReady) => {
		const only = { number: 1, title, version: version.name, bytes: sound.bytes, made, ends: link.ends, stems: 0 };
		return { ...place, notes: 0, openNotes: 0, mixes: [{ ...only, isReady, missing: isReady ? [] : ['sound'] }] };
	};
	const state = async () => (await ask('GET', `/api/v1/links/${link.id}`)).json();
	assert.deepEqual(await state(), tell(false));

	const sent = await send(ask, link, song.file);
	assert.equal(sent.status, 200);
	assert.deepEqual(await sent.json(), told);
	assert.deepEqual(await state(), tell(true));
	assert.deepEqual(await (await ask('GET', '/api/v1/links')).json(), { most: 25, mostMixes: 5, links: [tell(true)] });

	assert.equal((await stranger('GET', `/s/${link.id}`)).status, 200);
	const heard = Buffer.from(await (await stranger('GET', `/s/${link.id}/1.m4a`)).arrayBuffer());
	assert.ok(heard.equals(song.file));

	assert.equal((await ask('DELETE', `/api/v1/links/${link.id}`)).status, 204);
	assert.equal((await stranger('GET', `/s/${link.id}`)).status, 404);
	assert.equal((await stranger('GET', `/s/${link.id}/1.m4a`)).status, 404);
	assert.equal((await ask('GET', `/api/v1/links/${link.id}`)).status, 404);
	assert.equal((await ask('DELETE', `/api/v1/links/${link.id}`)).status, 404);
	assert.deepEqual(await (await ask('GET', '/api/v1/links')).json(), { most: 25, mostMixes: 5, links: [] });
	assert.deepEqual(await getTables(link.id), []);
	assert.deepEqual(await getFiles(link.id), []);
});

test('the list says how each link stands, the newest first', async () => {
	const ask = makePerson();
	const heard = await share(ask);
	for (const note of ['the-first', 'the-second']) {
		const answer = await makePerson()('PUT', `/api/v1/links/${heard.id}/notes/${note}`, {
			body: { at: 1, text: 'Louder', name: '' },
		});
		assert.equal(answer.status, 200);
	}
	const waiting = await make(ask, makeSong());
	const { links } = await (await ask('GET', '/api/v1/links')).json();
	const tell = ({ id, notes, mixes }) => ({ id, isReady: mixes.map(({ isReady }) => isReady), notes });
	assert.deepEqual(links.map(tell), [
		{ id: waiting.id, isReady: [false], notes: 0 },
		{ id: heard.id, isReady: [true], notes: 2 },
	]);
	// What someone sent last is on top, though its link is older.
	await until(() => Date.now() > waiting.ends - 30 * day, 'the next is made later');
	await share(ask, makeSong(), heard);
	const then = await (await ask('GET', '/api/v1/links')).json();
	assert.deepEqual(then.links.map(({ id }) => id), [heard.id, waiting.id]);
});

test('a link is its owner’s alone', async () => {
	const ask = makePerson();
	const link = await share(ask);
	const other = makePerson();
	const nobody = makePerson({ key: null });
	for (const [method, address, body] of [
		['GET', `/api/v1/links/${link.id}`],
		['DELETE', `/api/v1/links/${link.id}`],
		['PUT', `/api/v1/links/${link.id}/mixes/1/sound`, makeSong().file],
	]) {
		const answer = await other(method, address, { body });
		assert.equal(answer.status, 403);
		assert.equal(await getReason(answer), 'not_yours');
		assert.equal((await nobody(method, address, { body })).status, 401);
	}
	assert.equal((await nobody('POST', '/api/v1/links', { body: makeSong().body })).status, 401);
	assert.equal((await nobody('GET', '/api/v1/links')).status, 401);
	assert.deepEqual(await (await other('GET', '/api/v1/links')).json(), { most: 25, mostMixes: 5, links: [] });
	assert.equal((await nobody('GET', `/s/${link.id}`)).status, 200);
});

test('what isn’t there or can’t be done says so', async () => {
	const ask = makePerson();
	const id = 'A'.repeat(16);
	for (const [method, address] of [
		['GET', `/api/v1/links/${id}`],
		['DELETE', `/api/v1/links/${id}`],
		['PUT', `/api/v1/links/${id}/mixes/1/sound`],
		['GET', `/api/v1/links/${id}/notes`],
		['GET', `/api/v1/links/${id}/song`],
		['GET', '/api/v1/links/short'],
		['GET', '/api/v2/links'],
	]) {
		const answer = await ask(method, address, method === 'PUT' ? { body: 'x' } : {});
		assert.equal(answer.status, 404, address);
		assert.equal(await getReason(answer), 'not_found');
	}
	for (const [method, address] of [
		['PUT', '/api/v1/links'],
		['POST', `/api/v1/links/${id}/mixes/1/sound`],
		['POST', `/s/${id}`],
	])
		assert.equal((await ask(method, address)).status, 405);
	// Whoever tries addresses leaves nothing behind.
	assert.deepEqual(await getTables(id), []);
});

test('a song that makes no sense gets no link, and takes no place', async () => {
	const ask = makePerson();
	const refuse = async (changes, status, reason) => {
		const answer = await ask('POST', '/api/v1/links', { body: makeSong(changes).body });
		assert.equal(answer.status, status);
		assert.equal(await getReason(answer), reason);
	};
	await refuse({ title: '' }, 400, 'bad_request');
	await refuse({ sound: { bytes: 96_000_000, sha256: '0'.repeat(64) } }, 413, 'too_big');
	// More than Opus ever needs for four seconds.
	await refuse({ sound: { bytes: 400_000, sha256: '0'.repeat(64) } }, 413, 'too_big');
	await refuse({ title: 'x'.repeat(600_000) }, 413, 'too_big');
	const text = await ask('POST', '/api/v1/links', { body: 'not JSON' });
	assert.equal(text.status, 400);
	assert.deepEqual(await (await ask('GET', '/api/v1/links')).json(), { most: 25, mostMixes: 5, links: [] });
});

test('only the sound that was announced is taken, and nothing else stays', async () => {
	const ask = makePerson();
	const song = makeSong();
	const link = await make(ask, song);
	const refuse = async (file, status, reason, options) => {
		const answer = await send(ask, link, file, options);
		assert.equal(answer.status, status, reason);
		assert.equal(await getReason(answer), reason);
		assert.deepEqual(await getFiles(link.id), []);
		assert.equal((await ask('GET', `/s/${link.id}`)).status, 404);
	};
	await refuse(song.file.subarray(1), 422, 'not_the_sound');
	const other = Buffer.from(song.file);
	other[other.length - 1] ^= 1;
	await refuse(other, 422, 'not_the_sound');
	const stream = new Blob([song.file]).stream();
	await refuse(stream, 411, 'no_length', { duplex: 'half' });

	// Of all those tries only the right one counts.
	assert.equal((await send(ask, link, song.file)).status, 200);
	assert.equal((await ask('GET', `/s/${link.id}`)).status, 200);
});

test('a sound may be a tenth of a second longer or shorter than its song, and no more', async () => {
	const ask = makePerson();
	const file = makeOpus({ seconds: 4 });
	for (const [seconds, status] of [
		[4.09, 200],
		[3.91, 200],
		[4.11, 422],
		[3.89, 422],
	])
		assert.equal((await send(ask, await make(ask, makeSong({ file, seconds })), file)).status, status, `${seconds} s`);
});

test('a file that isn’t the song’s sound as Opus isn’t taken, whatever was announced', async () => {
	const ask = makePerson();
	for (const [changes, reason] of [
		[{ file: Buffer.from('<script>alert(1)</script>'.repeat(200)) }, 'not_opus'],
		[{ file: Buffer.alloc(5000) }, 'not_opus'],
		[{ file: makeOpus({ seconds: 4.2 }) }, 'not_the_sound'],
		[{ file: makeOpus({ seconds: 3.8 }) }, 'not_the_sound'],
	]) {
		const song = makeSong(changes);
		const link = await make(ask, song);
		const answer = await send(ask, link, song.file);
		assert.equal(answer.status, 422);
		assert.equal(await getReason(answer), reason);
		assert.deepEqual(await getFiles(link.id), []);
		assert.equal((await ask('GET', `/s/${link.id}`)).status, 404);
	}
});

test('nobody who makes a file can know where the server will look at it', async () => {
	// A tenth of it is something else, so that it is found out on about every second link.
	const file = makeOpus({ seconds: 100, packetBytes: 64 });
	const start = file.indexOf('mdat') + 4;
	file.fill(0, start + 40 * 50 * 64, start + 50 * 50 * 64);
	const statuses = await Promise.all(
		Array.from({ length: 40 }, async () => {
			const ask = makePerson();
			const song = makeSong({ seconds: 100, file });
			const link = await make(ask, song);
			const first = await send(ask, link, song.file);
			// The same file on the same link gets the same answer.
			assert.equal((await send(ask, link, song.file)).status, first.status);
			await ask('DELETE', `/api/v1/links/${link.id}`);
			return first.status;
		})
	);
	assert.deepEqual([...new Set(statuses)].sort(), [200, 422]);
});

test('a sound sent again, or twice at once, is the same sound', async () => {
	const ask = makePerson();
	const song = makeSong({ seconds: 20 });
	const link = await make(ask, song);
	const answers = await Promise.all([send(ask, link, song.file), send(ask, link, song.file)]);
	assert.deepEqual(answers.map(({ status }) => status), [200, 200]);
	assert.equal((await send(ask, link, song.file)).status, 200);
	const heard = Buffer.from(await (await ask('GET', `/s/${link.id}/1.m4a`)).arrayBuffer());
	assert.ok(heard.equals(song.file));
	assert.equal((await getFiles(link.id)).length, 1);
});

test('a link taken down while its sound is on the way leaves no file', async () => {
	const key = makeKey();
	const ask = makePerson({ key });
	const song = makeSong({ seconds: 60 });
	const link = await make(ask, song);
	const half = song.file.length / 2;
	const socket = await beginToAsk(key, 'PUT', link.upload.url, song.file, { bytes: half });
	await new Promise((go) => setTimeout(go, 200));
	assert.equal((await ask('DELETE', `/api/v1/links/${link.id}`)).status, 204);
	const answer = new Promise((go) => socket.once('data', (data) => go(data.toString())));
	socket.write(song.file.subarray(half));
	assert.match(await answer, /^HTTP\/1\.1 404 /);
	socket.destroy();
	assert.deepEqual(await getFiles(link.id), []);
});

test('a link takes its place once, and gives it back', async () => {
	const count = async () => (await askDesk('SELECT bytes FROM totals'))[0].bytes;
	const ask = makePerson();
	const song = makeSong();
	const before = await count();
	const link = await share(ask, song);
	await send(ask, link, song.file);
	assert.equal(await count(), before + song.file.length);
	await ask('DELETE', `/api/v1/links/${link.id}`);
	assert.equal(await count(), before);
	assert.deepEqual(await askDesk('SELECT * FROM mixes WHERE link = ?', link.id), []);
});

test('a key is known to the server by its SHA-256 alone', async () => {
	const key = makeKey();
	const link = await share(makePerson({ key }));
	const hash = createHash('sha256').update(key).digest('hex');
	assert.deepEqual(await askDesk('SELECT owner FROM mixes WHERE link = ?', link.id), [{ owner: hash }]);
	assert.deepEqual(await server.askLink(link.id, 'SELECT owner FROM link'), [{ owner: hash }]);
});
