// SPDX-License-Identifier: AGPL-3.0-or-later
// Several mixes of a song on one link: listeners hear each of them, the newest first, and the link lasts as long as the
// last one does.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { beginToAsk, make, makeKey, makeSong, send, startServer, until } from './share.js';
import { makeOpus } from './mp4.js';

const server = await startServer();
const { askDesk, askLink, env, getFiles, getTables, makePerson, share } = server;
const listener = makePerson({ key: null });

const day = 24 * 60 * 60_000;
const hash = (file) => createHash('sha256').update(file).digest('hex');
const getReason = async (response) => (await response.json()).error;
const getTotals = async () => (await askDesk('SELECT links, bytes FROM totals'))[0];
const getState = async (ask, link) => (await ask('GET', `/api/v1/links/${link.id}`)).json();
const getNumbers = async (ask, link) => (await getState(ask, link)).mixes.map(({ number }) => number);
const remove = (ask, link, number) => ask('DELETE', `/api/v1/links/${link.id}/mixes/${number}`);
const getSong = async (link) => (await listener('GET', `/api/v1/links/${link.id}/song`)).json();
/** The SHA-256 of what is heard of a mix, or why nothing is: a whole sound is too long to be shown where a check fails. */
const hear = async (link, number) => {
	const answer = await listener('GET', `/s/${link.id}/${number}.m4a`);
	return answer.status === 200 ? hash(Buffer.from(await answer.arrayBuffer())) : answer.status;
};

test('a new mix is heard on the link that is there, beside the one before', async () => {
	const ask = makePerson();
	const [first, second] = [makeSong({ mix: 'First mix' }), makeSong({ seconds: 6, title: 'House Groove II' })];
	const before = await getTotals();
	const link = await share(ask, first);
	const { made, ends } = (await getState(ask, link)).mixes[0];
	await until(() => Date.now() > made, 'the second is made later');

	const more = await make(ask, second, link);
	assert.deepEqual([more.id, more.page, more.mix], [link.id, link.page, 2]);
	assert.ok(more.ends > ends && more.ends <= Date.now() + 30 * day);
	assert.equal(more.upload.url, `${server.url.origin}/api/v1/links/${link.id}/mixes/2/sound`);
	// Until its sound is here, the other is heard alone, and the link ends with that. So it is while the server still looks
	// at the file that came.
	const tell = ({ body }, number, isReady) => {
		const { title, version, sound } = body;
		const missing = isReady ? [] : ['sound'];
		return { number, title, version: version.name, bytes: sound.bytes, stems: 0, isReady, missing };
	};
	const { mixes: waiting, ...state } = await getState(ask, link);
	assert.deepEqual(state, { id: link.id, page: link.page, ends, notes: 0, openNotes: 0 });
	const withoutTimes = (mixes) => mixes.map(({ made, ends, ...mix }) => mix);
	assert.deepEqual(withoutTimes(waiting), [tell(second, 2, false), tell(first, 1, true)]);
	assert.deepEqual((await getSong(link)).mixes.map(({ number }) => number), [1]);
	const [{ place }] = await askLink(link.id, 'SELECT place FROM sounds WHERE mix = 2');
	await env.SONGS.put(place, second.file);
	assert.equal(await hear(link, 2), 404);
	await env.SONGS.delete(place);
	assert.equal(await hear(link, 1), hash(first.file));

	const sent = await send(ask, more, second.file);
	assert.equal(sent.status, 200);
	const { upload, ...told } = more;
	assert.deepEqual(await sent.json(), told);
	const song = await getSong(link);
	assert.equal(song.title, 'House Groove II');
	assert.deepEqual(song.mixes.map(({ number, version }) => [number, version.name]), [[2, 'Second mix'], [1, 'First mix']]);
	assert.equal(await hear(link, 2), hash(second.file));
	assert.equal(await hear(link, 1), hash(first.file));

	// It is one link still, with room for both of its sounds.
	const { links } = await (await ask('GET', '/api/v1/links')).json();
	assert.equal(links.length, 1);
	assert.deepEqual(links[0], await getState(ask, link));
	assert.equal(links[0].ends, more.ends);
	assert.deepEqual(withoutTimes(links[0].mixes), [tell(second, 2, true), tell(first, 1, true)]);
	const bytes = first.file.length + second.file.length;
	assert.deepEqual(await getTotals(), { links: before.links + 1, bytes: before.bytes + bytes });

	assert.equal((await ask('DELETE', `/api/v1/links/${link.id}`)).status, 204);
	assert.deepEqual([await hear(link, 1), await hear(link, 2)], [404, 404]);
	assert.deepEqual(await getFiles(link.id), []);
	assert.deepEqual(await getTables(link.id), []);
	assert.deepEqual(await getTotals(), before);
});

test('only the link’s owner puts mixes on it and takes them down', async () => {
	const ask = makePerson();
	const link = await share(ask);
	const { body, file } = makeSong();
	const { upload } = await make(ask, { body }, link);
	const nobody = makePerson({ key: null });
	const mixes = `/api/v1/links/${link.id}/mixes`;
	for (const [method, address, sent] of [
		['POST', mixes, body],
		['PUT', upload.url, file],
		['DELETE', `${mixes}/1`],
	]) {
		const answer = await makePerson()(method, address, { body: sent });
		assert.equal(answer.status, 403, address);
		assert.equal(await getReason(answer), 'not_yours');
		assert.equal((await nobody(method, address, { body: sent })).status, 401);
	}
	assert.deepEqual(await getNumbers(ask, link), [2, 1]);

	// On a link that isn't there, no mix can be.
	const none = `/api/v1/links/${'A'.repeat(16)}/mixes`;
	for (const [method, address, sent] of [
		['POST', none, body],
		['PUT', `${none}/1/sound`, file],
		['DELETE', `${none}/1`],
		['PUT', `${mixes}/7/sound`, file],
		['DELETE', `${mixes}/7`],
		['DELETE', `${mixes}/0`],
	])
		assert.equal((await ask(method, address, { body: sent })).status, 404, address);
	assert.deepEqual(await getTables('A'.repeat(16)), []);
});

test('a mix is taken down alone, and the link with its last one', async () => {
	const ask = makePerson();
	const before = await getTotals();
	const songs = [makeSong({ mix: 'First mix' }), makeSong({ seconds: 6 }), makeSong({ seconds: 8, mix: 'Third mix' })];
	const link = await share(ask, songs[0]);
	for (const song of songs.slice(1)) await share(ask, song, link);
	assert.equal((await remove(ask, link, 2)).status, 204);
	assert.deepEqual(await getNumbers(ask, link), [3, 1]);
	assert.equal(await hear(link, 2), 404);
	assert.equal((await getFiles(link.id)).length, 2);
	const bytes = songs[0].file.length + songs[2].file.length;
	assert.deepEqual(await getTotals(), { links: before.links + 1, bytes: before.bytes + bytes });
	assert.equal((await remove(ask, link, 2)).status, 404);

	// What is newest then is so for everyone, and no number comes twice.
	assert.equal((await remove(ask, link, 3)).status, 204);
	assert.deepEqual((await getSong(link)).mixes.map(({ version }) => version.name), ['First mix']);
	assert.equal((await share(ask, songs[1], link)).mix, 4);
	assert.equal((await remove(ask, link, 4)).status, 204);

	assert.equal((await remove(ask, link, 1)).status, 204);
	assert.equal((await listener('GET', `/s/${link.id}`)).status, 404);
	assert.equal((await ask('POST', `/api/v1/links/${link.id}/mixes`, { body: songs[1].body })).status, 404);
	assert.deepEqual(await getTables(link.id), []);
	assert.deepEqual(await getTotals(), before);
});

test('a new mix takes the place of one that still waits for its sound', async () => {
	const ask = makePerson();
	const before = await getTotals();
	const [first, given, sent] = [makeSong(), makeSong({ seconds: 6 }), makeSong({ seconds: 8 })];
	const link = await share(ask, first);
	const note = { body: { at: 1, text: 'Louder', name: '' } };
	assert.equal((await makePerson()('PUT', `/api/v1/links/${link.id}/notes/on-the-first`, note)).status, 200);
	const waiting = await make(ask, given, link);
	const next = await make(ask, sent, link);
	assert.deepEqual(await getNumbers(ask, link), [3, 1]);
	assert.deepEqual(await askLink(link.id, 'SELECT id FROM notes'), [{ id: 'on-the-first' }]);
	const late = await send(ask, waiting, given.file);
	assert.equal(late.status, 404);
	assert.equal(await getReason(late), 'not_found');
	assert.equal((await send(ask, next, sent.file)).status, 200);
	assert.deepEqual(await getNumbers(ask, link), [3, 1]);
	assert.equal((await getFiles(link.id)).length, 2);
	assert.equal((await getTotals()).bytes, before.bytes + first.file.length + sent.file.length);
});

test('a mix that has to go while its sound is on its way leaves nothing of it', async () => {
	const key = makeKey();
	const ask = makePerson({ key });
	const [given, sent] = [makeSong({ seconds: 60 }), makeSong({ seconds: 8 })];
	const link = await share(ask);
	const waiting = await make(ask, given, link);
	const half = given.file.length / 2;
	const socket = await beginToAsk(key, 'PUT', waiting.upload.url, given.file, { bytes: half });
	await new Promise((go) => setTimeout(go, 200));
	const next = await make(ask, sent, link);
	const answer = new Promise((go) => socket.once('data', (data) => go(data.toString())));
	socket.write(given.file.subarray(half));
	assert.match(await answer, /^HTTP\/1\.1 404 /);
	socket.destroy();
	assert.equal((await getFiles(link.id)).length, 1);
	assert.equal((await send(ask, next, sent.file)).status, 200);
	assert.deepEqual(await getNumbers(ask, link), [3, 1]);
	assert.deepEqual([await hear(link, 2), await hear(link, 3)], [404, hash(sent.file)]);
});

test('a link has five mixes, and one more takes the oldest away once it is here', async () => {
	const ask = makePerson();
	const songs = [1, 2, 3, 4, 5, 6].map((number) => makeSong({ seconds: 2 * number, mix: `Mix ${number}` }));
	const link = await share(ask, songs[0]);
	const note = `/api/v1/links/${link.id}/notes/on-the-first`;
	await listener('PUT', note, { headers: { Authorization: `Bearer ${makeKey()}` }, body: { at: 1, text: 'Louder', name: '' } });
	for (const song of songs.slice(1, 5)) await share(ask, song, link);
	const before = await getTotals();
	const sixth = await make(ask, songs[5], link);
	assert.deepEqual(await getNumbers(ask, link), [6, 5, 4, 3, 2, 1]);
	assert.equal(await hear(link, 1), hash(songs[0].file));

	assert.equal((await send(ask, sixth, songs[5].file)).status, 200);
	assert.deepEqual(await getNumbers(ask, link), [6, 5, 4, 3, 2]);
	assert.equal(await hear(link, 1), 404);
	assert.equal(await hear(link, 2), hash(songs[1].file));
	assert.equal((await getFiles(link.id)).length, 5);
	const bytes = songs[5].file.length - songs[0].file.length;
	assert.deepEqual(await getTotals(), { ...before, bytes: before.bytes + bytes });
	// What was said of it stays.
	const { notes } = await (await listener('GET', `/api/v1/links/${link.id}/notes`)).json();
	assert.deepEqual(notes.map(({ mix, version, text }) => [mix, version, text]), [[1, 'Mix 1', 'Louder']]);
});

test('mixes of which much is said make room for a new one sooner', async () => {
	const ask = makePerson();
	// As many bars, and slices of them, as a link takes of a song.
	const bars = Array.from({ length: 3907 }, (_, bar) => bar / 1000);
	const waveform = Buffer.alloc(3906 * 64, 200).toString('base64');
	const large = (mix) => makeSong({ mix, bars, waveform });
	const link = await share(ask, large('Mix 1'));
	await share(ask, large('Mix 2'), link);
	assert.deepEqual(await getNumbers(ask, link), [2, 1]);
	await share(ask, large('Mix 3'), link);
	assert.deepEqual(await getNumbers(ask, link), [3, 2]);
	const [{ size }] = await askLink(link.id, 'SELECT sum(length(rest)) AS size FROM mixes');
	assert.ok(size > 600_000 && size < 800_000, `${size} bytes`);
	// And there is room for notes.
	const writer = { headers: { Authorization: `Bearer ${makeKey()}` }, body: { at: 1, text: 'x'.repeat(2000), name: '' } };
	assert.equal((await listener('PUT', `/api/v1/links/${link.id}/notes/12345678`, writer)).status, 200);
});

test('a mix counts for what one network sends in a day, and for the room of all songs, but not for one person’s 25', async () => {
	const known = (await askDesk('SELECT network FROM networks')).map(({ network }) => network);
	const ask = makePerson();
	const link = await share(ask);
	const [{ network }] = (await askDesk('SELECT network FROM networks')).filter(({ network }) => !known.includes(network));
	const [{ owner }] = await askDesk('SELECT DISTINCT owner FROM mixes WHERE link = ?', link.id);
	await askDesk(
		`INSERT INTO mixes (link, number, owner, title, version, bytes, made, ends)
		SELECT ?1 || value, 1, ?1, '', '', 1000, 0, ?2 FROM (
			WITH RECURSIVE numbers (value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < 24)
			SELECT value FROM numbers
		)`,
		...[owner, Date.now() + day]
	);
	const add = async (address = `/api/v1/links/${link.id}/mixes`) => {
		const answer = await ask('POST', address, { body: makeSong().body });
		return answer.status === 201 ? 'made' : `${answer.status} ${await getReason(answer)}`;
	};
	assert.equal(await add('/api/v1/links'), '409 too_many');
	assert.equal(await add(), 'made');

	assert.deepEqual(await askDesk('SELECT mixes FROM networks WHERE network = ?', network), [{ mixes: 2 }]);
	await askDesk('UPDATE networks SET mixes = 60 WHERE network = ?', network);
	assert.equal(await add(), '429 too_much_today');
	await askDesk('UPDATE networks SET mixes = 2, bytes = 499999000 WHERE network = ?', network);
	assert.equal(await add(), '429 too_much_today');
	await askDesk('UPDATE networks SET bytes = 0 WHERE network = ?', network);

	// A mix that gets no place leaves the link as it was, with the one that is on its way.
	await askDesk("INSERT INTO mixes VALUES ('large', 1, 'someone', '', '', 1e12, 0, ?)", Date.now() + day);
	const [before, files] = [await getState(ask, link), await getFiles(link.id)];
	assert.deepEqual(before.mixes.map(({ isReady }) => isReady), [false, true]);
	assert.equal(await add(), '507 full');
	assert.deepEqual(await getState(ask, link), before);
	assert.deepEqual(await getFiles(link.id), files);
	assert.equal((await listener('GET', `/s/${link.id}`)).status, 200);
	await askDesk("DELETE FROM mixes WHERE link = 'large' OR owner = ?", owner);
});

test('nobody who makes a file can know where the server will look at it, though the link is there', async () => {
	const key = makeKey();
	const link = await share(makePerson({ key }));
	// A tenth of it is something else, so that it is found out on about every second mix.
	const file = makeOpus({ seconds: 100, packetBytes: 64 });
	const start = file.indexOf('mdat') + 4;
	file.fill(0, start + 40 * 50 * 64, start + 50 * 50 * 64);
	const statuses = new Set();
	for (let time = 0; time < 40 && statuses.size < 2; ++time) {
		// From a network of its own each time: one makes only so many in a minute.
		const ask = makePerson({ key });
		const song = makeSong({ seconds: 100, file });
		const mix = await make(ask, song, link);
		statuses.add((await send(ask, mix, song.file)).status);
		await remove(ask, link, mix.mix);
	}
	assert.deepEqual([...statuses].sort(), [200, 422]);
});

test('each mix ends on its day, and the link with the last', async () => {
	// Four seconds after each was made.
	const short = await startServer({ vars: { LINK_DAYS: String(4000 / day) } });
	const ask = short.makePerson();
	const numbers = async (link) => {
		const answer = await ask('GET', `/api/v1/links/${link.id}`);
		return answer.status === 200 ? (await answer.json()).mixes.map(({ number }) => number) : answer.status;
	};
	const link = await short.share(ask);
	await new Promise((go) => setTimeout(go, 2000));
	const more = await short.share(ask, makeSong(), link);
	assert.deepEqual(await numbers(link), [2, 1]);
	await until(async () => (await short.getFiles()).length === 1, 'the first is gone');
	assert.ok(Date.now() >= link.ends && Date.now() < more.ends);
	assert.deepEqual(await numbers(link), [2]);
	assert.equal((await ask('GET', `/s/${link.id}`)).status, 200);
	await until(async () => (await short.getTables(link.id)).length === 0, 'the link is gone');
	assert.ok(Date.now() >= more.ends);
	assert.deepEqual(await short.getFiles(), []);
	assert.deepEqual(await short.askDesk('SELECT * FROM mixes'), []);
	assert.equal(await numbers(link), 404);
});

test('a mix whose sound never comes goes alone', async () => {
	const short = await startServer({ vars: { UPLOAD_HOURS: String(1500 / (day / 24)) } });
	const ask = short.makePerson();
	const link = await short.share(ask);
	await make(ask, makeSong(), link);
	const count = async () => (await (await ask('GET', `/api/v1/links/${link.id}`)).json()).mixes.length;
	assert.equal(await count(), 2);
	await until(async () => (await count()) === 1, 'the mix is gone');
	assert.equal((await ask('GET', `/s/${link.id}`)).status, 200);
	assert.deepEqual(await short.askDesk('SELECT link, number FROM mixes'), [{ link: link.id, number: 1 }]);
});

test('a link goes on while a new mix is on its way, though the day of the one before has come', async () => {
	const [ask, ann] = [makePerson(), makePerson()];
	const link = await share(ask);
	const notes = `/api/v1/links/${link.id}/notes`;
	const note = { body: { at: 1, text: 'Louder', name: '' } };
	assert.equal((await ann('PUT', `${notes}/the-first`, note)).status, 200);
	const song = makeSong({ mix: 'Third mix' });
	const more = await make(ask, song, link);
	await askLink(link.id, 'UPDATE mixes SET ends = ? WHERE number = 1', Date.now() - 1);
	// Nobody hears it for now, and nobody is told that it has ended: a page that is open would never ask again.
	for (const [method, address, sent] of [
		['GET', `/s/${link.id}`],
		['GET', `/api/v1/links/${link.id}/song`],
		['GET', notes],
		['PUT', `${notes}/the-first`, note],
		['PUT', `${notes}/the-second`, note],
		['DELETE', `${notes}/the-first`],
	])
		assert.equal((await ann(method, address, sent)).status, 503, `${method} ${address}`);
	assert.equal(await hear(link, 1), 404);
	const { ends, mixes } = await getState(ask, link);
	assert.deepEqual([ends, mixes.map(({ number }) => number)], [more.ends, [2]]);
	assert.equal((await send(ask, more, song.file)).status, 200);
	assert.deepEqual((await getSong(link)).mixes.map(({ version }) => version.name), ['Third mix']);
	assert.equal((await getFiles(link.id)).length, 1);
	const told = await (await ann('GET', notes)).json();
	assert.deepEqual(told.notes.map(({ id, mix }) => [id, mix]), [['the-first', 1]]);
});

test('a link that is taken down while a new mix is on its way keeps none of its notes', async () => {
	const ask = makePerson();
	const link = await share(ask);
	const note = { body: { at: 1, text: 'Louder', name: 'Ann' } };
	assert.equal((await makePerson()('PUT', `/api/v1/links/${link.id}/notes/the-first`, note)).status, 200);
	await make(ask, makeSong(), link);
	assert.equal((await ask('DELETE', `/api/v1/links/${link.id}`)).status, 204);
	assert.deepEqual(await askLink(link.id, 'SELECT * FROM notes'), []);
	// For an hour the server still knows of the mix, whose sound may be stored yet.
	assert.deepEqual(await askLink(link.id, 'SELECT number, rest FROM mixes'), [{ number: 2, rest: '' }]);
});
