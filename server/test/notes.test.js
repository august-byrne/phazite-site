// SPDX-License-Identifier: AGPL-3.0-or-later
// The notes on a link: everyone with it sees them all, and only who wrote one changes it.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { makeKey, makeSong, startServer } from './share.js';

const server = await startServer();
const { askLink, makePerson, restart, share } = server;
const owner = makePerson();

const put = (ask, link, id, note) => ask('PUT', `/api/v1/links/${link.id}/notes/${id}`, { body: note });
const remove = (ask, link, id) => ask('DELETE', `/api/v1/links/${link.id}/notes/${id}`);
const get = (ask, link, headers) => ask('GET', `/api/v1/links/${link.id}/notes`, { headers });
const getNotes = async (ask, link) => (await (await get(ask, link)).json()).notes;
const getReason = async (response) => (await response.json()).error;

test('everyone with the link sees every note, and which are theirs', async () => {
	const link = await share(owner);
	const [ann, ben] = [makePerson(), makePerson()];
	assert.deepEqual(await getNotes(ann, link), []);
	const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
	const before = Date.now();
	// To the last digit, as a bar starts there.
	const at = 60 / 31;
	const answer = await put(ann, link, first, { at, text: 'The snare is <b>loud</b>', name: 'Ann' });
	assert.equal(answer.status, 200);
	const { note } = await answer.json();
	const { made, ...rest } = note;
	assert.deepEqual(rest, { id: first, at, text: 'The snare is <b>loud</b>', name: 'Ann', isMine: true });
	assert.ok(made >= before && made <= Date.now());
	await put(ben, link, second, { at: 1, text: 'Nice' });
	await put(ben, link, third, { at, text: 'Yes', name: 'Ben' });

	// In the song's order, and at one moment in the order they were written.
	assert.deepEqual((await getNotes(ben, link)).map((note) => note.at), [1, at, at]);
	const seen = async (ask) => (await getNotes(ask, link)).map(({ id, name, isMine }) => [id, name, isMine]);
	assert.deepEqual(await seen(ann), [[second, '', false], [first, 'Ann', true], [third, 'Ben', false]]);
	assert.deepEqual(await seen(ben), [[second, '', true], [first, 'Ann', false], [third, 'Ben', true]]);
	const nobody = makePerson({ key: null });
	assert.deepEqual((await seen(nobody)).map(([, , isMine]) => isMine), [false, false, false]);
	assert.equal((await (await owner('GET', `/api/v1/links/${link.id}`)).json()).notes, 3);
	assert.ok(!JSON.stringify(await getNotes(ben, link)).includes('writer'));
});

test('a note is changed by who wrote it, and taken away by them or the song’s owner', async () => {
	const link = await share(owner);
	const [ann, ben] = [makePerson(), makePerson()];
	const id = randomUUID();
	const { note } = await (await put(ann, link, id, { at: 1, text: 'One', name: 'Ann' })).json();
	const changed = await (await put(ann, link, id, { at: 2, text: 'Two', name: 'Ann' })).json();
	assert.deepEqual(changed.note, { ...note, at: 2, text: 'Two' });

	for (const answer of [await put(ben, link, id, { at: 1, text: 'Mine', name: 'Ben' }), await remove(ben, link, id)]) {
		assert.equal(answer.status, 403);
		assert.equal(await getReason(answer), 'not_yours');
	}
	assert.equal((await put(owner, link, id, { at: 1, text: 'Not even the owner', name: '' })).status, 403);
	const nobody = makePerson({ key: null });
	assert.equal((await put(nobody, link, id, { at: 1, text: 'No key', name: '' })).status, 401);
	assert.equal((await remove(nobody, link, id)).status, 401);
	assert.deepEqual((await getNotes(ann, link)).map(({ text }) => text), ['Two']);

	assert.equal((await remove(ann, link, id)).status, 204);
	assert.deepEqual(await getNotes(ann, link), []);
	// Sent again, as after a lost answer.
	assert.equal((await remove(ann, link, id)).status, 204);
	await put(ann, link, id, { at: 1, text: 'Back', name: '' });
	assert.equal((await remove(owner, link, id)).status, 204);
	assert.deepEqual(await getNotes(ann, link), []);
});

test('who has the notes as they are gets none of them again', async () => {
	const link = await share(owner);
	const [ann, ben] = [makePerson(), makePerson()];
	const id = randomUUID();
	await put(ann, link, id, { at: 1, text: 'One', name: 'Ann' });
	const tag = (await get(ann, link)).headers.get('ETag');
	const again = async (ask, known) => (await get(ask, link, { 'If-None-Match': known })).status;
	assert.equal(await again(ann, tag), 304);
	// As Cloudflare writes it for an answer that it compressed.
	assert.equal(await again(ann, `W/${tag}`), 304);
	// Whose they are is another matter for everyone else.
	assert.equal(await again(ben, tag), 200);
	const changes = [
		() => put(ben, link, randomUUID(), { at: 1, text: 'Two', name: '' }),
		() => put(ann, link, id, { at: 1, text: 'One more', name: 'Ann' }),
		() => remove(ann, link, id),
	];
	for (const change of changes) {
		const known = (await get(ann, link)).headers.get('ETag');
		assert.equal(await again(ann, known), 304);
		await change();
		assert.equal(await again(ann, known), 200);
	}
});

test('a note that makes no sense isn’t taken', async () => {
	const song = makeSong({ seconds: 4 });
	const link = await share(owner, song);
	const ann = makePerson();
	for (const [note, status] of [
		[{ at: 1, text: '', name: '' }, 400],
		[{ at: 1, text: '  \n ', name: '' }, 400],
		[{ at: -1, text: 'Before', name: '' }, 400],
		[{ at: 4.5, text: 'After the end', name: '' }, 400],
		[{ at: '1', text: 'A text for a time', name: '' }, 400],
		[{ text: 'No time', name: '' }, 400],
		[{ at: 1, text: 'x'.repeat(2001), name: '' }, 413],
		[{ at: 1, text: 'x', name: 'x'.repeat(61) }, 413],
		[{ at: 1, text: 'x'.repeat(20_000), name: '' }, 413],
	])
		assert.equal((await put(ann, link, randomUUID(), note)).status, status, JSON.stringify(note).slice(0, 60));
	assert.equal((await put(ann, link, 'short', { at: 1, text: 'x', name: '' })).status, 404);
	assert.equal((await put(ann, link, `${'x'.repeat(7)}%2F`, { at: 1, text: 'x', name: '' })).status, 404);
	assert.deepEqual(await getNotes(ann, link), []);
	const longest = { at: 4, text: `${'Ж'.repeat(1999)}\n`.padEnd(2000, 'x'), name: 'Ж'.repeat(60) };
	assert.equal((await put(ann, link, randomUUID(), longest)).status, 200);
});

test('a link takes so many notes, and so many from one listener', async () => {
	const link = await share(owner);
	const key = makeKey();
	const ann = makePerson({ key });
	const first = randomUUID();
	await put(ann, link, first, { at: 1, text: 'First', name: '' });
	const [{ writer }] = await askLink(link.id, 'SELECT writer FROM notes');
	const fill = async (who, count) => {
		await askLink(
			link.id,
			`INSERT INTO notes SELECT value || ?1 || ?2, ?1, 1, 'x', '', 0 FROM (
				WITH RECURSIVE numbers (value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < ?2)
				SELECT value FROM numbers
			)`,
			...[who, count]
		);
		await restart(link.id);
	};
	await fill(writer, 199);
	const answer = await put(ann, link, randomUUID(), { at: 1, text: 'One too many', name: '' });
	assert.equal(answer.status, 409);
	assert.equal(await getReason(answer), 'too_many');
	// One that is there can still change, and others have room.
	assert.equal((await put(ann, link, first, { at: 1, text: 'Changed', name: '' })).status, 200);
	const ben = makePerson();
	assert.equal((await put(ben, link, randomUUID(), { at: 1, text: 'Mine', name: '' })).status, 200);
	await fill('someone', 299);
	assert.equal((await put(ben, link, randomUUID(), { at: 1, text: 'One too many', name: '' })).status, 409);
	assert.equal((await getNotes(ben, link)).length, 500);
});

test('a link takes no more in its notes than was set aside for its database', async () => {
	const link = await share(owner);
	const ann = makePerson();
	const [first, second] = [randomUUID(), randomUUID()];
	await put(ann, link, first, { at: 1, text: 'First', name: '' });
	// Larger than a note may be, as that fills the two megabytes with a hundred of them.
	const long = 'x'.repeat(20_000);
	await askLink(
		link.id,
		`INSERT INTO notes SELECT value || '-long-note', 'someone', 1, ?, '', 0 FROM (
			WITH RECURSIVE numbers (value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < 100)
			SELECT value FROM numbers
		)`,
		long
	);
	await restart(link.id);
	for (const id of [first, second])
		assert.equal((await put(ann, link, id, { at: 1, text: 'One too many', name: '' })).status, 409);
	assert.equal((await getNotes(ann, link)).find(({ id }) => id === first).text, 'First');
	// What is taken away gives its room back.
	for (let number = 1; number <= 10; ++number)
		assert.equal((await remove(owner, link, `${number}-long-note`)).status, 204);
	assert.equal((await put(ann, link, second, { at: 1, text: 'There is room', name: '' })).status, 200);
});

test('the notes go with their link', async () => {
	const link = await share(owner);
	const ann = makePerson();
	const id = randomUUID();
	await put(ann, link, id, { at: 1, text: 'One', name: '' });
	await owner('DELETE', `/api/v1/links/${link.id}`);
	assert.equal((await get(ann, link)).status, 404);
	assert.equal((await put(ann, link, id, { at: 1, text: 'One', name: '' })).status, 404);
	assert.equal((await remove(ann, link, id)).status, 404);
	assert.deepEqual(await server.getTables(link.id), []);
});
