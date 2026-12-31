// SPDX-License-Identifier: AGPL-3.0-or-later
// The stems of a mix: they come in a second file, a mix is heard once both are here, and only the newest keeps its own.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { makeOpus, makeStems } from './mp4.js';
import { beginToAsk, listen, make, makeKey, makeSong, send, sendStems, startServer, tellOf } from './share.js';

const server = await startServer();
const { askDesk, askLink, env, getFiles, getTables, makePerson, runHourly, share } = server;
const listener = makePerson({ key: null });

const hash = (file) => createHash('sha256').update(file).digest('hex');
const getReason = async (response) => (await response.json()).error;
const getMixes = async (ask, link) => (await (await ask('GET', `/api/v1/links/${link.id}`)).json()).mixes;
const getSong = async (link) => (await listener('GET', `/api/v1/links/${link.id}/song`)).json();
const getBytes = async (link) =>
	(await askDesk('SELECT number, bytes FROM mixes WHERE link = ? ORDER BY number', link.id)).map(({ bytes }) => bytes);
/** The SHA-256 of what is heard of a mix, or why nothing is. */
const hear = async (link, name) => {
	const answer = await listener('GET', `/s/${link.id}/${name}.m4a`);
	return answer.status === 200 ? hash(Buffer.from(await answer.arrayBuffer())) : answer.status;
};
const names = ['Drums', 'Bass', 'Lead'];

test('a mix with stems is heard once both of its files are here, whichever comes first', async () => {
	const ask = makePerson();
	const song = makeSong({ stems: names });
	const bytes = song.file.length + song.stemsFile.length;
	const sends = { sound: (link) => send(ask, link, song.file), stems: (link) => sendStems(ask, link, song.stemsFile) };
	for (const [first, second] of [['sound', 'stems'], ['stems', 'sound']]) {
		const link = await make(ask, song);
		assert.equal(link.stemsUpload.method, 'PUT');
		assert.equal(link.stemsUpload.url, `${server.url.origin}/api/v1/links/${link.id}/mixes/1/stems`);
		const tell = async () => {
			const [{ number, bytes, stems, isReady, missing }] = await getMixes(ask, link);
			return { number, bytes, stems, isReady, missing };
		};
		assert.deepEqual(await tell(), { number: 1, bytes, stems: 3, isReady: false, missing: ['sound', 'stems'] });
		assert.deepEqual(await getBytes(link), [bytes]);

		const answer = await sends[first](link);
		assert.equal(answer.status, 200);
		const { upload, stemsUpload, ...told } = link;
		assert.deepEqual(await answer.json(), told);
		assert.deepEqual(await tell(), { number: 1, bytes, stems: 3, isReady: false, missing: [second] });
		for (const address of ['', '/1.m4a', '/1-stems.m4a'])
			assert.equal((await listener('GET', `/s/${link.id}${address}`)).status, 404, address);

		assert.equal((await sends[second](link)).status, 200);
		assert.deepEqual(await tell(), { number: 1, bytes, stems: 3, isReady: true, missing: [] });
		assert.equal(await hear(link, '1'), hash(song.file));
		assert.equal(await hear(link, '1-stems'), hash(song.stemsFile));
		const [mix] = (await getSong(link)).mixes;
		assert.deepEqual(mix.stems, { tracks: song.body.stems.tracks, sound: `/s/${link.id}/1-stems.m4a` });
		const page = await (await listener('GET', `/s/${link.id}`)).text();
		assert.deepEqual(JSON.parse(/<script[^>]* id="data"[^>]*>(.*?)<\/script>/s.exec(page)[1]).mixes, [mix]);

		assert.equal((await ask('DELETE', `/api/v1/links/${link.id}`)).status, 204);
		assert.equal(await hear(link, '1-stems'), 404);
		assert.deepEqual(await getFiles(link.id), []);
		assert.deepEqual(await getTables(link.id), []);
		assert.deepEqual(await getBytes(link), []);
	}
});

test('a player gets a part of the stems, which has a moment of all of them', async () => {
	const ask = makePerson();
	const song = makeSong({ seconds: 20, stems: names });
	const link = await share(ask, song);
	const [start, end] = [song.stemsFile.length - 40_000, song.stemsFile.length - 1];
	const part = await listener('GET', `/s/${link.id}/1-stems.m4a`, { headers: { Range: `bytes=${start}-${end}` } });
	assert.equal(part.status, 206);
	assert.equal(part.headers.get('Content-Type'), 'audio/mp4');
	assert.equal(part.headers.get('Content-Range'), `bytes ${start}-${end}/${song.stemsFile.length}`);
	assert.ok(Buffer.from(await part.arrayBuffer()).equals(song.stemsFile.subarray(start)));
});

test('whoever listens to the link hears of a new mix as the last of its files is here, not before', async () => {
	const ask = makePerson();
	const link = await share(ask);
	const { hear, leave } = await listen(listener, link);
	const { changes } = await hear();
	const song = makeSong({ stems: names });
	const more = await make(ask, song, link);
	await sendStems(ask, more, song.stemsFile);
	assert.equal((await getSong(link)).mixes.length, 1);
	await send(ask, more, song.file);
	assert.deepEqual(await hear(), { id: link.id, changes: changes + 1 });
	assert.equal((await getSong(link)).mixes.length, 2);
	leave();
});

test('only the newest mix that is heard has its stems', async () => {
	const ask = makePerson();
	const [first, second, third] = [
		makeSong({ mix: 'First mix', stems: names }),
		makeSong({ mix: 'Second mix', stems: ['Drums', 'Voice'] }),
		makeSong({ mix: 'Third mix' }),
	];
	const getStems = async (link) => (await getSong(link)).mixes.map(({ stems }) => stems?.tracks.map(({ name }) => name));
	const link = await share(ask, first);
	const [{ bytes: before }] = await askDesk('SELECT bytes FROM totals');

	// Until the next one is heard, nothing changes.
	const more = await make(ask, second, link);
	await send(ask, more, second.file);
	assert.deepEqual(await getStems(link), [names]);
	assert.equal(await hear(link, '1-stems'), hash(first.stemsFile));
	assert.equal(await hear(link, '2-stems'), 404);

	assert.equal((await sendStems(ask, more, second.stemsFile)).status, 200);
	assert.deepEqual(await getStems(link), [['Drums', 'Voice'], undefined]);
	assert.equal(await hear(link, '1-stems'), 404);
	assert.equal(await hear(link, '2-stems'), hash(second.stemsFile));
	assert.equal(await hear(link, '1'), hash(first.file));
	assert.equal((await getFiles(link.id)).length, 3);
	// What has gone takes no room.
	const added = second.file.length + second.stemsFile.length;
	assert.deepEqual(await getBytes(link), [first.file.length, added]);
	const [{ bytes }] = await askDesk('SELECT bytes FROM totals');
	assert.equal(bytes, before - first.stemsFile.length + added);
	const tell = ({ number, bytes, stems, isReady, missing }) => [number, bytes, stems, isReady, missing];
	assert.deepEqual((await getMixes(ask, link)).map(tell), [
		[2, added, 2, true, []],
		[1, first.file.length, 0, true, []],
	]);
	// Sent again, they aren't wanted anymore.
	const again = await sendStems(ask, link, first.stemsFile);
	assert.deepEqual([again.status, await getReason(again)], [404, 'not_found']);

	await share(ask, third, link);
	assert.deepEqual(await getStems(link), [undefined, undefined, undefined]);
	assert.equal((await getFiles(link.id)).length, 3);
	// Nor do they come back.
	assert.equal((await ask('DELETE', `/api/v1/links/${link.id}/mixes/3`)).status, 204);
	assert.deepEqual(await getStems(link), [undefined, undefined]);
	assert.deepEqual(await getBytes(link), [first.file.length, second.file.length]);
});

test('stems sent again, or twice at once, are the same stems', async () => {
	const ask = makePerson();
	const song = makeSong({ seconds: 20, stems: names });
	const link = await make(ask, song);
	const answers = await Promise.all([1, 2, 3].map(() => sendStems(ask, link, song.stemsFile)));
	assert.deepEqual(answers.map(({ status }) => status), [200, 200, 200]);
	assert.equal((await send(ask, link, song.file)).status, 200);
	assert.equal((await sendStems(ask, link, song.stemsFile)).status, 200);
	assert.equal(await hear(link, '1-stems'), hash(song.stemsFile));
	assert.equal((await getFiles(link.id)).length, 2);
});

test('only the stems that were announced are taken', async () => {
	const file = makeStems({ seconds: 4 });
	for (const [sent, reason, announced = tellOf(sent)] of [
		[file.subarray(1), 'not_the_sound', tellOf(file)],
		[Buffer.concat([file.subarray(0, -1), Buffer.from([file.at(-1) ^ 1])]), 'not_the_sound', tellOf(file)],
		[makeOpus({ seconds: 4 }), 'not_opus'],
		[makeStems({ seconds: 4, count: 2 }), 'not_opus'],
		[makeStems({ seconds: 4, count: 4 }), 'not_opus'],
		[makeStems({ seconds: 4.2 }), 'not_the_sound'],
		[Buffer.from('<script>alert(1)</script>'.repeat(200)), 'not_opus'],
	]) {
		const ask = makePerson();
		const song = makeSong({ stems: names });
		song.body.stems.sound = announced;
		const link = await make(ask, song);
		assert.equal((await send(ask, link, song.file)).status, 200);
		const answer = await sendStems(ask, link, sent);
		assert.deepEqual([answer.status, await getReason(answer)], [422, reason]);
		assert.equal((await getFiles(link.id)).length, 1);
		assert.equal((await listener('GET', `/s/${link.id}`)).status, 404);
		await ask('DELETE', `/api/v1/links/${link.id}`);
	}
	// A mix without them takes none.
	const ask = makePerson();
	const link = await make(ask, makeSong());
	assert.equal(link.stemsUpload, undefined);
	const answer = await ask('PUT', `/api/v1/links/${link.id}/mixes/1/stems`, { body: file });
	assert.equal(answer.status, 404);
});

test('nobody but the link’s owner sends stems, and nobody hears those of another mix', async () => {
	const ask = makePerson();
	const song = makeSong({ stems: names });
	const link = await make(ask, song);
	const [other, nobody] = [makePerson(), makePerson({ key: null })];
	assert.equal((await sendStems(other, link, song.stemsFile)).status, 403);
	assert.equal((await sendStems(nobody, link, song.stemsFile)).status, 401);
	assert.deepEqual(await getFiles(link.id), []);
	assert.equal((await send(ask, link, song.file)).status, 200);
	assert.equal((await sendStems(ask, link, song.stemsFile)).status, 200);
	for (const name of ['0-stems', '2-stems', '1-stem', '1-stems2']) assert.equal(await hear(link, name), 404, name);
});

test('stems that are too large get no link', async () => {
	const ask = makePerson();
	const count = async () => (await askDesk('SELECT link FROM mixes')).length;
	const before = await count();
	const { body } = makeSong({ stems: names });
	const tell = (bytes) => ({ ...body, stems: { ...body.stems, sound: { ...body.stems.sound, bytes } } });
	// Three of them, four seconds long.
	for (const [bytes, status] of [[95e6, 413], [3 * 4 * 75_000 + 1, 413], [3 * 4 * 75_000, 201]])
		assert.equal((await ask('POST', '/api/v1/links', { body: tell(bytes) })).status, status, `${bytes} bytes`);
	assert.equal(await count(), before + 1);
});

test('stems count for the room that all songs may take', async () => {
	const ask = makePerson();
	const song = makeSong({ stems: names });
	const [{ bytes }] = await askDesk('SELECT bytes FROM totals');
	const large = 9.5e9 - bytes - song.file.length - song.stemsFile.length;
	await askDesk("INSERT INTO mixes VALUES ('large', 1, 'someone', '', '', ?, 0, 9e12)", large + 1);
	assert.equal((await ask('POST', '/api/v1/links', { body: song.body })).status, 507);
	await askDesk("UPDATE mixes SET bytes = ? WHERE link = 'large'", large);
	assert.equal((await ask('POST', '/api/v1/links', { body: song.body })).status, 201);
	await askDesk("DELETE FROM mixes WHERE link = 'large'");
});

test('a mix whose stems never come goes with the sound that did', async () => {
	const ask = makePerson();
	const link = await share(ask);
	const song = makeSong({ stems: names });
	await send(ask, await make(ask, song, link), song.file);
	assert.equal((await getFiles(link.id)).length, 2);
	await askLink(link.id, 'UPDATE mixes SET until = ? WHERE number = 2', Date.now() - 1);
	assert.deepEqual((await getMixes(ask, link)).map(({ number }) => number), [1]);
	await env.LINKS.getByName(link.id).end(undefined, 2);
	assert.equal((await getFiles(link.id)).length, 1);
	assert.equal((await getSong(link)).mixes.length, 1);
	await runHourly();
	assert.equal((await getFiles(link.id)).length, 1);
});

test('stems that arrive as their mix goes leave no file', async () => {
	const key = makeKey();
	const ask = makePerson({ key });
	const song = makeSong({ seconds: 20, stems: names });
	const link = await share(ask);
	const more = await make(ask, song, link);
	const half = song.stemsFile.length / 2;
	const socket = await beginToAsk(key, 'PUT', more.stemsUpload.url, song.stemsFile, { bytes: half });
	await new Promise((go) => setTimeout(go, 200));
	assert.equal((await ask('DELETE', `/api/v1/links/${link.id}/mixes/2`)).status, 204);
	const answer = new Promise((go) => socket.once('data', (data) => go(data.toString())));
	socket.write(song.stemsFile.subarray(half));
	assert.match(await answer, /^HTTP\/1\.1 404 /);
	socket.destroy();
	assert.equal((await getFiles(link.id)).length, 1);
});

test('stems that arrive once more after a newer mix took theirs away leave no file', async () => {
	const key = makeKey();
	const ask = makePerson({ key });
	const song = makeSong({ seconds: 20, stems: names });
	const link = await make(ask, song);
	const half = song.stemsFile.length / 2;
	// The server waits for this one, as the stems aren't here yet, but another sends them first.
	const socket = await beginToAsk(key, 'PUT', link.stemsUpload.url, song.stemsFile, { bytes: half });
	await new Promise((go) => setTimeout(go, 200));
	assert.equal((await sendStems(ask, link, song.stemsFile)).status, 200);
	assert.equal((await send(ask, link, song.file)).status, 200);
	await share(ask, makeSong(), link);
	const answer = new Promise((go) => socket.once('data', (data) => go(data.toString())));
	socket.write(song.stemsFile.subarray(half));
	assert.match(await answer, /^HTTP\/1\.1 404 /);
	socket.destroy();
	assert.equal((await getFiles(link.id)).length, 2);
	assert.equal(await hear(link, '1'), hash(song.file));
});

test('a note says which stem it is about, and does so after the stems have gone', async () => {
	const ask = makePerson();
	const link = await share(ask, makeSong({ stems: names }));
	const notes = `/api/v1/links/${link.id}/notes`;
	const ann = makePerson();
	const put = async (id, body) => (await (await ann('PUT', `${notes}/${id}`, { body })).json()).note;
	const about = { at: 1, text: 'Louder', name: 'Ann' };
	assert.equal((await put('about-bass', { ...about, stem: 'Bass' })).stem, 'Bass');
	assert.equal((await put('about-all', about)).stem, '');
	await share(ask, makeSong(), link);
	const told = await (await listener('GET', notes)).json();
	assert.deepEqual(told.notes.map(({ id, mix, stem }) => [id, mix, stem]).sort(), [
		['about-all', 1, ''],
		['about-bass', 1, 'Bass'],
	]);
	// It is another note then: whoever ticked it off hadn't heard this.
	assert.equal((await ask('PUT', `${notes}/about-bass/done`)).status, 200);
	assert.equal((await put('about-bass', { ...about, mix: 1, stem: 'Bass' })).isDone, true);
	assert.equal((await put('about-bass', { ...about, mix: 1, stem: 'Drums' })).isDone, false);
	assert.equal((await put('about-bass', { ...about, mix: 1 })).stem, '');
});
