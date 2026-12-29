// SPDX-License-Identifier: AGPL-3.0-or-later
// What happens while a part of Cloudflare fails: nothing is half made, and a link that ends does so for everyone at
// once, though something of it can't be deleted before later.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { beginToAsk, make, makeKey, makeSong, send, startServer, until } from './share.js';

const server = await startServer({ main: 'test/broken.js' });
const { askDesk, askLink, env, getFiles, getTables, makePerson, runHourly, share } = server;
const hour = 60 * 60_000;

/** Rings for a link that is over once more, as an hour later. */
async function ringLater(id) {
	await askLink(id, 'UPDATE link SET over = over - ?', hour);
	return env.LINKS.getByName(id).ring();
}

test('a link that can’t say whether it has a place gives it back when its time to begin is over', async () => {
	const ask = makePerson();
	await env.SONGS.put('broken', '');
	const answer = await ask('POST', '/api/v1/links', { body: makeSong().body });
	assert.equal(answer.status, 503);
	assert.equal(answer.headers.get('Retry-After'), '30');
	await env.SONGS.delete('broken');
	const [{ id }] = await askDesk('SELECT id FROM links');
	const { at } = await env.LINKS.getByName(id).ring();
	assert.ok(at > Date.now() + 0.9 * hour && at < Date.now() + 1.1 * hour);
	assert.deepEqual(await askDesk('SELECT * FROM links'), []);
	await ringLater(id);
	assert.deepEqual(await getTables(id), []);
	assert.equal((await ask('POST', '/api/v1/links', { body: makeSong().body })).status, 201);
	await askDesk('DELETE FROM links');
});

test('a link that is asked to begin twice at once is there only if it has a place', async () => {
	const { sound, ...song } = makeSong().body;
	const [id, made] = ['B'.repeat(16), Date.now()];
	const link = { id, owner: 'a'.repeat(64), song, sound, made, ends: made + 24 * hour };
	const begin = (most) =>
		env.LINKS.getByName(id).begin(link, `until/2030-01-01/${id}.m4a`, made + hour, '203.0.113.250', most);
	const isBooked = async () => (await askDesk('SELECT id FROM links WHERE id = ?', id)).length > 0;
	// While the first hears that there is no room, there is some for the second.
	await Promise.all([begin(0), begin(1e9)]);
	assert.equal((await getTables(id)).length > 0, await isBooked());

	// Asked again later, it asks the desk again.
	await env.SONGS.put('broken', '');
	await assert.rejects(begin(1e9));
	await env.SONGS.delete('broken');
	assert.equal(await begin(1e9), undefined);
	assert.ok((await getTables(id)).length > 0 && (await isBooked()));
	await askDesk('DELETE FROM links WHERE id = ?', id);
});

test('a sound that is here stays when it can’t be looked at once more', async () => {
	const ask = makePerson();
	const song = makeSong();
	const link = await make(ask, song);
	const headers = { 'X-Unreadable': '' };
	const answers = await Promise.all([send(ask, link, song.file), send(ask, link, song.file, { headers })]);
	assert.deepEqual(answers.map(({ status }) => status), [200, 503]);
	const heard = await ask('GET', `/s/${link.id}/song.m4a`);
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

	const isThere = async () => (await getFiles()).some((file) => file.includes(link.id));
	assert.ok(await isThere());
	const [page, api] = [`/s/${link.id}`, `/api/v1/links/${link.id}`];
	for (const address of [page, `${page}/song.m4a`, api, `${api}/notes`])
		assert.equal((await ask('GET', address)).status, 404, address);
	assert.equal((await ask('PUT', `/api/v1/links/${link.id}/sound`, { body: song.file })).status, 404);

	const stub = env.LINKS.getByName(link.id);
	await assert.rejects(stub.ring());
	const [{ over }] = await askLink(link.id, 'SELECT over FROM link');
	assert.ok(Date.now() - over < 60_000);
	await env.SONGS.delete('broken');
	const { at } = await stub.ring();
	// It tries again in ten minutes, however often it failed.
	assert.ok(at > Date.now() + 9 * 60_000 && at < Date.now() + 11 * 60_000);
	assert.ok(!(await isThere()));
	assert.deepEqual(await getTables(link.id), []);
	assert.deepEqual(await askDesk('SELECT id FROM links WHERE id = ?', link.id), []);
});

test('the list has a link that can’t say how it stands, and none that is over', async () => {
	const ask = makePerson();
	const [link, over] = [await share(ask), await share(ask)];
	await env.SONGS.put('broken', '');
	assert.equal((await ask('DELETE', `/api/v1/links/${over.id}`)).status, 503);
	assert.equal((await askDesk('SELECT id FROM links WHERE id = ?', over.id)).length, 1);
	const answer = await ask('GET', '/api/v1/links');
	assert.equal(answer.status, 200);
	const { links } = await answer.json();
	assert.equal(links.length, 1);
	const { made, bytes, ...listed } = links[0];
	const { id, page, ends } = link;
	assert.deepEqual(listed, { id, page, ends, title: 'House Groove', version: 'Second mix' });
	await env.SONGS.delete('broken');
	for (const { id } of [link, over]) await env.LINKS.getByName(id).end();
	assert.deepEqual(await askDesk('SELECT id FROM links WHERE id IN (?, ?)', link.id, over.id), []);
});

test('a link whose database takes nothing more can still be taken down, with its sound and without', async () => {
	const ask = makePerson();
	const links = [await share(ask), await make(ask, makeSong())];
	await env.SONGS.put('full', '');
	for (const { id } of links) {
		assert.equal((await ask('DELETE', `/api/v1/links/${id}`)).status, 204);
		assert.deepEqual(await getTables(id), []);
		assert.deepEqual(await askDesk('SELECT id FROM links WHERE id = ?', id), []);
		assert.ok((await getFiles()).every((file) => !file.includes(id)));
	}
	await env.SONGS.delete('full');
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
	const isThere = async () => (await getFiles()).some((name) => name.includes(link.id));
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
	const stub = env.LINKS.getByName(link.id);
	assert.equal((await ask('DELETE', `/api/v1/links/${link.id}`)).status, 204);
	assert.equal((await ask('GET', `/api/v1/links/${link.id}`)).status, 404);
	assert.deepEqual(await askDesk('SELECT id FROM links WHERE id = ?', link.id), []);

	const answer = new Promise((go) => socket.once('data', (data) => go(data.toString())));
	socket.write(song.file.subarray(half));
	assert.match(await answer, /^HTTP\/1\.1 503 /);
	socket.destroy();
	const isThere = async () => (await getFiles()).some((name) => name.includes(link.id));
	assert.ok(await isThere());
	const { at } = await ringLater(link.id);
	assert.ok(at > Date.now() + 0.9 * hour && at < Date.now() + 1.1 * hour);
	assert.ok(!(await isThere()));
	assert.deepEqual(await getTables(link.id), []);
});

test('the hourly work goes on after one link fails, and says that it failed', async () => {
	const ask = makePerson();
	const [late, other] = [await share(ask), await share(ask)];
	await askDesk('UPDATE links SET ends = 0 WHERE id = ?', late.id);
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

test('a link’s database reads the notes once, however often they are asked for', async () => {
	const ask = makePerson();
	const link = await share(ask);
	const getNotes = async () => (await (await ask('GET', `/api/v1/links/${link.id}/notes`)).json()).notes;
	for (let count = 0; count < 20; ++count)
		await ask('PUT', `/api/v1/links/${link.id}/notes/${randomUUID()}`, { body: { at: 1, text: `${count}`, name: '' } });
	assert.equal((await getNotes()).length, 20);
	const stub = env.LINKS.getByName(link.id);
	await stub.countRows();
	for (let time = 0; time < 10; ++time) await getNotes();
	// What the link is, each time, and nothing else.
	const rows = await stub.countRows();
	assert.ok(rows <= 20, `It read ${rows} rows.`);
});
