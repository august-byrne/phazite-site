// SPDX-License-Identifier: AGPL-3.0-or-later
// What happens while a part of Cloudflare fails: nothing is half made, and what ends does so for everyone at once, though
// something of it can't be deleted before later.

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { beginToAsk, listen, make, makeKey, makeSong, send, sendStems, startServer, until } from './share.js';

const server = await startServer({ main: 'test/broken.js' });
const { askDesk, askLink, env, getFiles, getTables, makePerson, restart, runHourly, share } = server;
const hour = 60 * 60_000;
const isInAnHour = (time) => time > Date.now() + 0.9 * hour && time < Date.now() + 1.1 * hour;
const isInTenMinutes = (time) => time > Date.now() + 9 * 60_000 && time < Date.now() + 11 * 60_000;

/** Rings for a link once more, as an hour later. */
async function ringLater(id) {
	await askLink(id, 'UPDATE mixes SET over = over - ?1, until = until - ?1', hour);
	return env.LINKS.getByName(id).ring();
}

test('a link that can’t say whether it has a place gives it back when its time to begin is over', async () => {
	const ask = makePerson();
	await env.SONGS.put('broken', '');
	const answer = await ask('POST', '/api/v1/links', { body: makeSong().body });
	assert.equal(answer.status, 503);
	assert.equal(answer.headers.get('Retry-After'), '30');
	await env.SONGS.delete('broken');
	const [{ link: id }] = await askDesk('SELECT link FROM mixes');
	// Nothing happens before it is time.
	assert.ok(isInAnHour((await env.LINKS.getByName(id).ring()).at));
	assert.equal((await askDesk('SELECT * FROM mixes')).length, 1);
	assert.ok(isInAnHour((await ringLater(id)).at));
	assert.deepEqual(await askDesk('SELECT * FROM mixes'), []);
	await ringLater(id);
	assert.deepEqual(await getTables(id), []);
	assert.equal((await ask('POST', '/api/v1/links', { body: makeSong().body })).status, 201);
	await askDesk('DELETE FROM mixes');
});

test('a link for which there is no place never begins, and so writes nothing', async () => {
	const probe = env.LINKS.getByName('probe');
	const key = makeKey();
	const ask = makePerson({ key });
	const tryToMake = async () => (await ask('POST', '/api/v1/links', { body: makeSong().body })).status;
	const before = await probe.countBegun();
	const book = 'INSERT INTO mixes VALUES (?, 1, ?, ?, ?, ?, 0, 9e12)';
	// There is room for all but the last of its bytes.
	await askDesk(book, 'large', 'someone', '', '', 9_500_000_000 - makeSong().file.length + 1);
	assert.equal(await tryToMake(), 507);
	await askDesk("DELETE FROM mixes WHERE link = 'large'");
	const owner = createHash('sha256').update(key).digest('hex');
	for (let number = 1; number <= 25; ++number) await askDesk(book, `link ${number}`, owner, '', '', 1000);
	assert.equal(await tryToMake(), 409);
	assert.equal(await probe.countBegun(), before);
	await askDesk('DELETE FROM mixes');
	assert.equal(await tryToMake(), 201);
	assert.equal(await probe.countBegun(), before + 1);
	await askDesk('DELETE FROM mixes');
});

test('a link that is asked to begin twice at once is there only if it has a place', async () => {
	const { sound, ...song } = makeSong().body;
	const [id, made] = ['B'.repeat(16), Date.now()];
	const at = (place) => [{ ...sound, kind: 'sound', stems: [], place }];
	const times = { made, until: made + hour, ends: made + 24 * hour };
	const mix = { song, sounds: at(`until/2030-01-01/${id}.m4a`), ...times };
	const begin = (most) => env.LINKS.getByName(id).begin(id, 'a'.repeat(64), mix, '203.0.113.250', most);
	const isBooked = async () => (await askDesk('SELECT * FROM mixes WHERE link = ?', id)).length > 0;
	// While the first hears that there is no room, there is some for the second.
	await Promise.all([begin(0), begin(1e9)]);
	assert.equal((await getTables(id)).length > 0, await isBooked());

	// Asked again later, it asks the desk again.
	await env.SONGS.put('broken', '');
	await assert.rejects(begin(1e9));
	await env.SONGS.delete('broken');
	assert.equal(await begin(1e9), 1);
	assert.ok((await getTables(id)).length > 0 && (await isBooked()));
	assert.deepEqual(await askLink(id, 'SELECT number FROM mixes'), [{ number: 1 }]);

	// So it is with one more mix: asked for twice, it is one, with the same number for both.
	const add = (place) => env.LINKS.getByName(id).addMix('a'.repeat(64), { ...mix, sounds: at(place) }, '203.0.113.250', 1e9);
	assert.deepEqual(await Promise.all([add('one'), add('one')]), [2, 2]);
	assert.equal(await add('one'), 2);
	assert.equal(await add('another'), 3);
	// Then the one before has gone, and doesn't come back, however late somebody asks for it again.
	assert.equal(await add('one'), 'not_found');
	assert.deepEqual(await askDesk('SELECT number FROM mixes WHERE link = ?', id), [{ number: 3 }]);

	// When all of it is over, nothing is left for one that begins under the same name.
	const link = env.LINKS.getByName(id);
	assert.equal(await link.finishSound(3), true);
	assert.equal((await link.putNote('b'.repeat(64), 'a-note-on-it', { at: 1, text: 'Louder', name: '' })).text, 'Louder');
	assert.equal(await link.end(), undefined);
	await ringLater(id);
	assert.deepEqual(await getTables(id), []);
	assert.equal(await begin(1e9), 1);
	assert.equal(await link.finishSound(1), true);
	assert.deepEqual((await link.getNotes()).notes, []);
	await askDesk('DELETE FROM mixes WHERE link = ?', id);
});

test('a sound that is here stays when it can’t be looked at once more', async () => {
	const ask = makePerson();
	const song = makeSong();
	const link = await make(ask, song);
	const headers = { 'X-Unreadable': '' };
	const answers = await Promise.all([send(ask, link, song.file), send(ask, link, song.file, { headers })]);
	assert.deepEqual(answers.map(({ status }) => status), [200, 503]);
	const heard = await ask('GET', `/s/${link.id}/1.m4a`);
	assert.equal(heard.status, 200);
	assert.ok(Buffer.from(await heard.arrayBuffer()).equals(song.file));
});

test('a sound that can’t be deleted now is deleted later, and nobody hears it meanwhile', async () => {
	const ask = makePerson();
	const song = makeSong();
	const link = await share(ask, song);
	await env.SONGS.put('broken', '');
	const answer = await ask('DELETE', `/api/v1/links/${link.id}`);
	assert.equal(answer.status, 503);
	assert.equal((await answer.json()).error, 'try_again');

	const isThere = async () => (await getFiles(link.id)).length > 0;
	assert.ok(await isThere());
	const [page, api] = [`/s/${link.id}`, `/api/v1/links/${link.id}`];
	for (const address of [page, `${page}/1.m4a`, api, `${api}/notes`])
		assert.equal((await ask('GET', address)).status, 404, address);
	assert.equal((await ask('PUT', `${api}/mixes/1/sound`, { body: song.file })).status, 404);
	assert.equal((await ask('POST', `${api}/mixes`, { body: song.body })).status, 404);

	const stub = env.LINKS.getByName(link.id);
	await assert.rejects(stub.ring());
	const [{ over }] = await askLink(link.id, 'SELECT over FROM mixes');
	assert.ok(Date.now() - over < 60_000);
	await env.SONGS.delete('broken');
	// It tries again in ten minutes, however often it failed.
	assert.ok(isInTenMinutes((await stub.ring()).at));
	assert.ok(!(await isThere()));
	assert.deepEqual(await getTables(link.id), []);
	assert.deepEqual(await askDesk('SELECT * FROM mixes WHERE link = ?', link.id), []);
});

test('a mix whose sound can’t be deleted now is gone for everyone, and the others stay', async () => {
	const ask = makePerson();
	const link = await share(ask, makeSong({ mix: 'First mix' }));
	await share(ask, makeSong(), link);
	const api = `/api/v1/links/${link.id}`;
	await env.SONGS.put('broken', '');
	assert.equal((await ask('DELETE', `${api}/mixes/1`)).status, 503);
	assert.equal((await ask('GET', `/s/${link.id}/1.m4a`)).status, 404);
	assert.equal((await ask('GET', `/s/${link.id}/2.m4a`)).status, 200);
	const { mixes } = await (await ask('GET', `${api}/notes`)).json();
	assert.deepEqual(mixes.map(({ number }) => number), [2]);
	assert.equal((await ask('DELETE', `${api}/mixes/1`)).status, 404);
	assert.equal((await getFiles(link.id)).length, 2);
	await env.SONGS.delete('broken');
	const stub = env.LINKS.getByName(link.id);
	assert.ok(isInTenMinutes((await stub.ring()).at));
	assert.equal((await getFiles(link.id)).length, 1);
	assert.deepEqual(await askDesk('SELECT number FROM mixes WHERE link = ?', link.id), [{ number: 2 }]);
	// Then the clock is set for the day of the one that is left.
	assert.ok((await stub.ring()).at > Date.now() + 29 * 24 * hour);
});

test('a new mix that can’t say whether it has a place gives it back in time, and the link goes on', async () => {
	const ask = makePerson();
	const link = await share(ask, makeSong({ mix: 'First mix' }));
	const { bytes } = (await askDesk('SELECT bytes FROM totals'))[0];
	await env.SONGS.put('broken', '');
	const song = makeSong();
	const answer = await ask('POST', `/api/v1/links/${link.id}/mixes`, { body: song.body });
	assert.equal(answer.status, 503);
	assert.equal((await ask('GET', `/s/${link.id}/1.m4a`)).status, 200);
	await env.SONGS.delete('broken');
	const getNumbers = () => askDesk('SELECT number FROM mixes WHERE link = ?', link.id);
	// Nobody was told of it, so there is none, whoever guesses where its sound would go.
	const { mixes } = await (await ask('GET', `/api/v1/links/${link.id}`)).json();
	assert.deepEqual(mixes.map(({ number }) => number), [1]);
	const guessed = `/api/v1/links/${link.id}/mixes/2/sound`;
	assert.equal((await ask('PUT', guessed, { body: song.file })).status, 404);
	assert.equal((await getFiles(link.id)).length, 1);
	assert.equal((await getNumbers()).length, 2);
	const ring = () => env.LINKS.getByName(link.id).ring();
	assert.ok(isInAnHour((await ring()).at));
	assert.equal((await getNumbers()).length, 2);
	await askLink(link.id, 'UPDATE mixes SET until = until - ?', hour);
	await ring();
	assert.deepEqual(await getNumbers(), [{ number: 1 }]);
	assert.equal((await askDesk('SELECT bytes FROM totals'))[0].bytes, bytes);
	assert.equal((await ask('GET', `/s/${link.id}`)).status, 200);

	// Nor does it take the place of one that waits for its sound.
	const waiting = await make(ask, song, link);
	assert.equal(waiting.mix, 3);
	await env.SONGS.put('broken', '');
	assert.equal((await ask('POST', `/api/v1/links/${link.id}/mixes`, { body: song.body })).status, 503);
	await env.SONGS.delete('broken');
	await ring();
	assert.equal((await send(ask, waiting, song.file)).status, 200);
});

test('a new mix is heard though the oldest can’t go before later', async () => {
	const ask = makePerson();
	const link = await share(ask);
	for (let count = 0; count < 4; ++count) await share(ask, makeSong(), link);
	const song = makeSong();
	const sixth = await make(ask, song, link);
	await env.SONGS.put('broken', '');
	assert.equal((await send(ask, sixth, song.file)).status, 200);
	assert.equal((await ask('GET', `/s/${link.id}/6.m4a`)).status, 200);
	assert.equal((await ask('GET', `/s/${link.id}/1.m4a`)).status, 404);
	assert.equal((await getFiles(link.id)).length, 6);
	await env.SONGS.delete('broken');
	await env.LINKS.getByName(link.id).ring();
	assert.equal((await getFiles(link.id)).length, 5);
	assert.equal((await askDesk('SELECT * FROM mixes WHERE link = ?', link.id)).length, 5);
});

test('a new mix is heard though the stems of the one before can’t go before later', async () => {
	const ask = makePerson();
	const stems = ['Drums', 'Bass'];
	const [first, second] = [makeSong({ stems }), makeSong({ stems })];
	const link = await share(ask, first);
	const more = await make(ask, second, link);
	assert.equal((await send(ask, more, second.file)).status, 200);
	await env.SONGS.put('stuck', '');
	assert.equal((await sendStems(ask, more, second.stemsFile)).status, 200);
	const getHeard = async () => (await (await ask('GET', `/s/${link.id}/1-stems.m4a`)).status);
	const { mixes } = await (await ask('GET', `/api/v1/links/${link.id}/song`)).json();
	assert.deepEqual(mixes.map(({ number, stems }) => [number, stems?.tracks.length]), [[2, 2], [1, undefined]]);
	assert.equal(await getHeard(), 404);
	assert.equal((await getFiles(link.id)).length, 4);
	// They still take their room, and there is another try in ten minutes.
	const getBytes = () => askDesk('SELECT bytes FROM mixes WHERE link = ? AND number = 1', link.id);
	assert.deepEqual(await getBytes(), [{ bytes: first.file.length + first.stemsFile.length }]);
	const ringing = env.LINKS.getByName(link.id);
	await assert.rejects(ringing.ring());
	await env.SONGS.delete('stuck');
	assert.ok(isInTenMinutes((await ringing.ring()).at));
	assert.equal((await getFiles(link.id)).length, 3);
	assert.deepEqual(await getBytes(), [{ bytes: first.file.length }]);
	// Then nothing is left to do until the first of them ends.
	assert.ok((await ringing.ring()).at > Date.now() + 24 * hour);
	assert.equal((await ask('GET', `/s/${link.id}/2-stems.m4a`)).status, 200);
	assert.equal((await ask('GET', `/s/${link.id}/1.m4a`)).status, 200);
});

test('a new mix is there though the one that waited can’t go before later', async () => {
	const ask = makePerson();
	const link = await share(ask);
	const [given, sent] = [makeSong({ seconds: 6 }), makeSong()];
	const waiting = await make(ask, given, link);
	await env.SONGS.put('stuck', '');
	const next = await make(ask, sent, link);
	assert.equal(next.mix, 3);
	assert.equal((await send(ask, waiting, given.file)).status, 404);
	assert.equal((await send(ask, next, sent.file)).status, 200);
	await env.SONGS.delete('stuck');
	await env.LINKS.getByName(link.id).ring();
	const booked = await askDesk('SELECT number FROM mixes WHERE link = ? ORDER BY number', link.id);
	assert.deepEqual(booked, [{ number: 1 }, { number: 3 }]);
});

test('the list has a link that can’t say how it stands, and none that is over', async () => {
	const ask = makePerson();
	const [link, over] = [await share(ask), await share(ask)];
	await env.SONGS.put('broken', '');
	assert.equal((await ask('DELETE', `/api/v1/links/${over.id}`)).status, 503);
	assert.equal((await askDesk('SELECT * FROM mixes WHERE link = ?', over.id)).length, 1);
	const answer = await ask('GET', '/api/v1/links');
	assert.equal(answer.status, 200);
	const { links } = await answer.json();
	assert.equal(links.length, 1);
	const [{ made, bytes }] = links[0].mixes;
	const { id, page, ends } = link;
	const mix = { number: 1, title: 'House Groove', version: 'Second mix', bytes, made, ends };
	assert.deepEqual(links[0], { id, page, ends, mixes: [mix] });
	await env.SONGS.delete('broken');
	for (const { id } of [link, over]) await env.LINKS.getByName(id).end();
	assert.deepEqual(await askDesk('SELECT * FROM mixes WHERE link IN (?, ?)', link.id, over.id), []);
});

test('a link whose database takes nothing more can still be taken down, with its sound and without', async () => {
	const ask = makePerson();
	const links = [await share(ask), await make(ask, makeSong())];
	await env.SONGS.put('full', '');
	for (const { id } of links) {
		assert.equal((await ask('DELETE', `/api/v1/links/${id}`)).status, 204);
		assert.deepEqual(await getTables(id), []);
		assert.deepEqual(await askDesk('SELECT * FROM mixes WHERE link = ?', id), []);
		assert.deepEqual(await getFiles(id), []);
	}
	await env.SONGS.delete('full');
});

test('one mix can still be taken down where the database takes nothing more', async () => {
	const ask = makePerson();
	const link = await share(ask);
	await share(ask, makeSong(), link);
	const waiting = await make(ask, makeSong(), link);
	await env.SONGS.put('full', '');
	for (const number of [1, waiting.mix])
		assert.equal((await ask('DELETE', `/api/v1/links/${link.id}/mixes/${number}`)).status, 204);
	await env.SONGS.delete('full');
	assert.deepEqual(await askLink(link.id, 'SELECT number FROM mixes'), [{ number: 2 }]);
	assert.deepEqual(await askDesk('SELECT number FROM mixes WHERE link = ?', link.id), [{ number: 2 }]);
	assert.equal((await getFiles(link.id)).length, 1);
	assert.equal((await ask('GET', `/s/${link.id}/2.m4a`)).status, 200);
});

test('a clock that can’t be set for the next mix, as the database takes nothing more, rings again', async () => {
	const ask = makePerson();
	const link = await share(ask);
	await share(ask, makeSong(), link);
	await askLink(link.id, 'UPDATE mixes SET ends = ? WHERE number = 1', Date.now() - 1);
	const stub = env.LINKS.getByName(link.id);
	await env.SONGS.put('full', '');
	// Cloudflare rings once more soon where that fails.
	await assert.rejects(stub.ring(), /clock/);
	assert.deepEqual(await askLink(link.id, 'SELECT number FROM mixes'), [{ number: 2 }]);
	await env.SONGS.delete('full');
	await stub.ring();
	assert.ok((await stub.ring()).at > Date.now() + 29 * 24 * hour);
});

test('a sound that comes to a link that is over is deleted', async () => {
	const key = makeKey();
	const ask = makePerson({ key });
	const song = makeSong({ seconds: 60 });
	const link = await make(ask, song);
	const half = song.file.length / 2;
	const socket = await beginToAsk(key, 'PUT', link.upload.url, song.file, { bytes: half });
	await new Promise((go) => setTimeout(go, 200));
	await env.SONGS.put('broken', '');
	assert.equal((await ask('DELETE', `/api/v1/links/${link.id}`)).status, 503);
	const answer = new Promise((go) => socket.once('data', (data) => go(data.toString())));
	socket.write(song.file.subarray(half));
	const isThere = async () => (await getFiles(link.id)).length > 0;
	await until(isThere, 'the file is there');
	assert.match(await answer, /^HTTP\/1\.1 404 /);
	await until(async () => !(await isThere()), 'the file is gone');
	assert.equal((await ask('GET', `/s/${link.id}`)).status, 404);
	await env.SONGS.delete('broken');
	assert.equal((await ask('DELETE', `/api/v1/links/${link.id}`)).status, 404);
	await ringLater(link.id);
	assert.deepEqual(await getTables(link.id), []);
	socket.destroy();
});

test('a sound that comes to a link that is over goes within the hour, though its request breaks off', async () => {
	const key = makeKey();
	const ask = makePerson({ key });
	const song = makeSong({ seconds: 60 });
	const link = await make(ask, song);
	const half = song.file.length / 2;
	// It is stored, but can't be looked at.
	const options = { bytes: half, headers: ['X-Unreadable: yes'] };
	const socket = await beginToAsk(key, 'PUT', link.upload.url, song.file, options);
	await new Promise((go) => setTimeout(go, 200));
	// It is taken down a minute before its sound would have come too late. That time counts no more, and what was said of it
	// goes at once.
	await askLink(link.id, 'UPDATE mixes SET until = ?', Date.now() + 60_000);
	assert.equal((await ask('DELETE', `/api/v1/links/${link.id}`)).status, 204);
	assert.equal((await ask('GET', `/api/v1/links/${link.id}`)).status, 404);
	assert.deepEqual(await askDesk('SELECT * FROM mixes WHERE link = ?', link.id), []);
	assert.deepEqual(await askLink(link.id, 'SELECT rest FROM mixes'), [{ rest: '' }]);

	const answer = new Promise((go) => socket.once('data', (data) => go(data.toString())));
	socket.write(song.file.subarray(half));
	assert.match(await answer, /^HTTP\/1\.1 503 /);
	socket.destroy();
	const isThere = async () => (await getFiles(link.id)).length > 0;
	assert.ok(await isThere());
	assert.ok(isInAnHour((await ringLater(link.id)).at));
	assert.ok(!(await isThere()));
	assert.deepEqual(await getTables(link.id), []);
});

test('the hourly work goes on after one link fails, and says that it failed', async () => {
	const ask = makePerson();
	const [late, other] = [await share(ask), await share(ask)];
	await askDesk('UPDATE mixes SET ends = 0 WHERE link = ?', late.id);
	await env.SONGS.put('until/2020-01-01/x.m4a', 'x');
	await env.SONGS.put('broken', '');
	assert.equal((await runHourly()).outcome, 'exception');
	assert.equal((await ask('GET', `/s/${late.id}`)).status, 404);
	assert.equal((await ask('GET', `/s/${other.id}`)).status, 200);
	assert.ok(!(await getFiles()).includes('until/2020-01-01/x.m4a'));
	await env.SONGS.delete('broken');
	assert.equal((await runHourly()).outcome, 'ok');
	assert.deepEqual(await getTables(late.id), []);
});

test('a note that can’t be written whole isn’t there at all', async () => {
	const ask = makePerson();
	const link = await share(ask);
	const notes = `/api/v1/links/${link.id}/notes`;
	const getTexts = async () => (await (await ask('GET', notes)).json()).notes.map(({ text }) => text);
	const write = async () => (await ask('PUT', `${notes}/12345678`, { body: { at: 1, text: 'One', name: '' } })).status;
	await env.SONGS.put('crowded', '');
	assert.equal(await write(), 503);
	assert.deepEqual(await getTexts(), []);
	await env.SONGS.delete('crowded');
	assert.equal(await write(), 200);
	await restart(link.id);
	assert.deepEqual(await getTexts(), ['One']);
});

test('a reply that can’t be written whole isn’t there at all, and nobody hears of it', async () => {
	const ask = makePerson();
	const link = await share(ask);
	const notes = `/api/v1/links/${link.id}/notes`;
	await ask('PUT', `${notes}/12345678`, { body: { at: 1, text: 'One', name: '' } });
	const get = async () => {
		const answer = await ask('GET', notes);
		return [answer.headers.get('ETag'), (await answer.json()).notes[0].replies.map(({ text }) => text)];
	};
	const [tag] = await get();
	const write = async (text) => (await ask('PUT', `${notes}/12345678/replies/12345678`, { body: { text } })).status;
	const listening = await listen(ask, link);
	const { changes } = await listening.hear();
	await env.SONGS.put('crowded', '');
	assert.equal(await write('No'), 503);
	assert.deepEqual(await get(), [tag, []]);
	await env.SONGS.delete('crowded');
	assert.equal(await write('Yes'), 200);
	await restart(link.id);
	assert.deepEqual((await get())[1], ['Yes']);
	// Whoever listens hears of what was written, and of nothing else.
	assert.equal(await write('Yes, now'), 200);
	assert.deepEqual([await listening.hear(), await listening.hear()].map((heard) => heard.changes - changes), [1, 2]);
	listening.leave();
});

test('a link’s database reads the notes once, however often they are asked for', async () => {
	const ask = makePerson();
	const link = await share(ask);
	const getNotes = async () => (await (await ask('GET', `/api/v1/links/${link.id}/notes`)).json()).notes;
	for (let count = 0; count < 20; ++count) {
		const address = `/api/v1/links/${link.id}/notes/${randomUUID()}`;
		await ask('PUT', address, { body: { at: 1, text: `${count}`, name: '' } });
		await ask('PUT', `${address}/replies/12345678`, { body: { text: 'Yes' } });
	}
	assert.equal((await getNotes()).length, 20);
	const stub = env.LINKS.getByName(link.id);
	await stub.countRows();
	for (let time = 0; time < 10; ++time) await getNotes();
	// What the link and its mix are, each time, and nothing else.
	const rows = await stub.countRows();
	assert.ok(rows <= 40, `It read ${rows} rows.`);
});
