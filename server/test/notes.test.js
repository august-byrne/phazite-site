// SPDX-License-Identifier: AGPL-3.0-or-later
// The notes on a link: everyone with it sees them all, and only who wrote one changes it.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { make, makeKey, makeSong, send, startServer } from './share.js';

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
	const { made, bar, ...rest } = note;
	const about = { mix: 1, version: 'Second mix', at, stem: '', text: 'The snare is <b>loud</b>', name: 'Ann' };
	assert.deepEqual(rest, { id: first, ...about, isDone: false, isMine: true, replies: [] });
	assert.ok(Math.abs(bar - (1 + at / 2)) < 1e-9, `bar ${bar}`);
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
	assert.deepEqual(changed.note, { ...note, at: 2, bar: 2, text: 'Two' });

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
	const { headers } = await get(ann, link);
	// The browser asks each time, and nothing in between keeps them.
	assert.equal(headers.get('Cache-Control'), 'private, no-cache');
	const tag = headers.get('ETag');
	const again = async (ask, known) => (await get(ask, link, { 'If-None-Match': known })).status;
	assert.equal(await again(ann, tag), 304);
	// As Cloudflare writes it for an answer that it compressed.
	assert.equal(await again(ann, `W/${tag}`), 304);
	// Whose they are is another matter for everyone else.
	assert.equal(await again(ben, tag), 200);
	const changes = [
		() => put(ben, link, randomUUID(), { at: 1, text: 'Two', name: '' }),
		() => put(ann, link, id, { at: 1, text: 'One more', name: 'Ann' }),
		() => put(ann, link, id, { at: 1.5, text: 'One more', name: 'Ann' }),
		() => put(ann, link, id, { at: 1.5, text: 'One more', name: 'Anna' }),
		() => remove(ann, link, id),
	];
	for (const change of changes) {
		const known = (await get(ann, link)).headers.get('ETag');
		assert.equal(await again(ann, known), 304);
		await change();
		assert.equal(await again(ann, known), 200);
		// Asked for again, as after an answer that got lost, it is nothing new for anyone.
		const then = (await get(ann, link)).headers.get('ETag');
		if (change !== changes[0]) await change();
		assert.equal(await again(ann, then), 304);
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
			`INSERT INTO notes (id, writer, at, text, name, made) SELECT value || ?1 || ?2, ?1, 1, 'x', '', 0 FROM (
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
	// Larger than a note may be, as that fills their 600 KB with thirty of them.
	const long = 'x'.repeat(20_000);
	await askLink(
		link.id,
		`INSERT INTO notes (id, writer, at, text, name, made) SELECT value || '-long-note', 'someone', 1, ?, '', 0 FROM (
			WITH RECURSIVE numbers (value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < 32)
			SELECT value FROM numbers
		)`,
		long
	);
	await restart(link.id);
	for (const id of [first, second])
		assert.equal((await put(ann, link, id, { at: 1, text: 'One too many', name: '' })).status, 409);
	assert.equal((await getNotes(ann, link)).find(({ id }) => id === first).text, 'First');
	// What is taken away gives its room back.
	for (let number = 1; number <= 6; ++number)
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

//======================================================================================================================
// Notes on several mixes.

/** A song of so many bars, each this long. */
const makeBars = (mix, count, length) => {
	const bars = Array.from({ length: count + 1 }, (_, bar) => bar * length);
	return makeSong({ mix, seconds: count * length + 1, bars, waveform: Buffer.alloc(count, 9).toString('base64') });
};
const tick = (ask, link, id, method = 'PUT') => ask(method, `/api/v1/links/${link.id}/notes/${id}/done`);

test('a note is about one mix, and says its bar, by which it has its place on the others', async () => {
	const owner = makePerson();
	// The same eight bars, slower and then faster.
	const link = await share(owner, makeBars('First mix', 8, 2));
	const ann = makePerson();
	const [early, late, first, fast] = ['on-the-early', 'on-the-late', 'on-the-first', 'on-the-fast'];
	await put(ann, link, first, { at: 9, text: 'Bar 5 and a half', name: '' });
	await share(owner, makeBars('Second mix', 8, 1), link);

	// About the newest, unless it says which.
	const about = async (id, note) => {
		const { note: got } = await (await put(ann, link, id, { text: 'x', name: '', ...note })).json();
		return [got.mix, got.version, got.at, got.bar];
	};
	assert.deepEqual(await about(early, { at: 2.25 }), [2, 'Second mix', 2.25, 3.25]);
	assert.deepEqual(await about(early, { mix: 1, at: 2.5 }), [1, 'First mix', 2.5, 2.25]);
	// What rings on after the last bar goes on in bars as long as that.
	assert.deepEqual(await about(late, { mix: 1, at: 17 }), [1, 'First mix', 17, 9.5]);
	// By their bars they come one after the other, wherever those are in the mix that each is about.
	assert.deepEqual(await about(fast, { mix: 2, at: 7 }), [2, 'Second mix', 7, 8]);
	const { notes, mixes } = await (await get(ann, link)).json();
	assert.deepEqual(notes.map(({ id, bar }) => [id, bar]), [[early, 2.25], [first, 5.5], [fast, 8], [late, 9.5]]);
	const { made, ends } = mixes[0];
	assert.ok(made <= Date.now() && ends > made);
	assert.deepEqual(mixes.map(({ number, title, version }) => [number, title, version]), [
		[2, 'House Groove', 'Second mix'],
		[1, 'House Groove', 'First mix'],
	]);

	assert.equal((await put(ann, link, late, { mix: 1, at: 17.5, text: 'x', name: '' })).status, 400);
	assert.equal((await put(ann, link, late, { mix: 2, at: 9.5, text: 'x', name: '' })).status, 400);
	for (const mix of [0, 1.5, '1', null])
		assert.equal((await put(ann, link, late, { mix, at: 1, text: 'x', name: '' })).status, 400, String(mix));
});

test('a note outlives its mix, and one that comes too late for that is about the newest', async () => {
	const owner = makePerson();
	const link = await share(owner, makeBars('First mix', 8, 2));
	const ann = makePerson();
	const id = 'on-the-first';
	await put(ann, link, id, { mix: 1, at: 9, text: 'Louder', name: 'Ann' });
	await share(owner, makeBars('Second mix', 8, 1), link);
	assert.equal((await owner('DELETE', `/api/v1/links/${link.id}/mixes/1`)).status, 204);
	const [{ made, isMine, isDone, replies, ...note }] = await getNotes(ann, link);
	assert.deepEqual(note, { id, mix: 1, version: 'First mix', at: 9, bar: 5.5, stem: '', text: 'Louder', name: 'Ann' });

	// Its words can still change, and it stays where it was.
	const say = async (sent) => (await (await put(ann, link, id, { text: 'Much louder', name: 'Ann', ...sent })).json()).note;
	assert.deepEqual(await say({ mix: 1, at: 9 }), { ...note, text: 'Much louder', made, isMine, isDone, replies });
	// Elsewhere it is about a mix that is there: at the same time, or, in a shorter one, at its end.
	const moved = await say({ mix: 1, at: 3 });
	assert.deepEqual([moved.mix, moved.version, moved.at, moved.bar], [2, 'Second mix', 3, 4]);
	const late = { mix: 1, at: 15, text: 'x', name: '' };
	const { note: other } = await (await put(ann, link, 'too-late-for-it', late)).json();
	assert.deepEqual([other.mix, other.at, other.bar], [2, 9, 10]);
	// Sent again, as after an answer that got lost, it is the same note, which may be ticked off by then.
	await tick(owner, link, 'too-late-for-it');
	const known = (await get(ann, link)).headers.get('ETag');
	const { note: again } = await (await put(ann, link, 'too-late-for-it', late)).json();
	assert.deepEqual(again, { ...other, isDone: true });
	assert.equal((await get(ann, link, { 'If-None-Match': known })).status, 304);
});

test('a note that its writer puts on another mix is there, at its bar there, and open again', async () => {
	const owner = makePerson();
	const link = await share(owner, makeBars('First mix', 8, 2));
	await share(owner, makeBars('Second mix', 8, 1), link);
	const ann = makePerson();
	const [id, note] = ['on-the-first', { at: 4, text: 'Louder', name: 'Ann' }];
	await put(ann, link, id, { mix: 1, ...note });
	await tick(owner, link, id);
	const { note: moved } = await (await put(ann, link, id, { mix: 2, ...note })).json();
	assert.deepEqual([moved.mix, moved.version, moved.bar, moved.isDone], [2, 'Second mix', 5, false]);
});

test('the song’s owner ticks a note off, until its writer changes it', async () => {
	const owner = makePerson();
	const link = await share(owner);
	const [ann, ben] = [makePerson(), makePerson()];
	const [id, other] = [randomUUID(), randomUUID()];
	const note = { mix: 1, at: 1, text: 'Louder', name: 'Ann' };
	await put(ann, link, id, note);
	await put(ann, link, other, { at: 2, text: 'Longer', name: 'Ann' });
	const count = async () => {
		const { notes, openNotes } = await (await owner('GET', `/api/v1/links/${link.id}`)).json();
		return [notes, openNotes];
	};
	const isDone = async () => (await getNotes(ben, link)).find((note) => note.id === id).isDone;
	assert.deepEqual(await count(), [2, 2]);

	const nobody = makePerson({ key: null });
	for (const method of ['PUT', 'DELETE']) {
		for (const ask of [ann, ben]) {
			const answer = await tick(ask, link, id, method);
			assert.equal(answer.status, 403);
			assert.equal(await getReason(answer), 'not_yours');
		}
		assert.equal((await tick(nobody, link, id, method)).status, 401);
		assert.equal((await tick(owner, link, randomUUID(), method)).status, 404);
	}
	const known = (await get(ann, link)).headers.get('ETag');
	const answer = await tick(owner, link, id);
	assert.equal(answer.status, 200);
	const { note: ticked } = await answer.json();
	assert.deepEqual([ticked.id, ticked.text, ticked.isDone, ticked.isMine], [id, 'Louder', true, false]);
	assert.equal((await get(ann, link, { 'If-None-Match': known })).status, 200);
	assert.equal(await isDone(), true);
	assert.deepEqual(await count(), [2, 1]);
	// Twice is once, and changes nothing for those who have the notes.
	const tag = (await get(ann, link)).headers.get('ETag');
	assert.equal((await tick(owner, link, id)).status, 200);
	assert.equal((await get(ann, link, { 'If-None-Match': tag })).status, 304);

	// The same note sent again, as after a lost answer, stays done, and so does one whose writer gives another name.
	await put(ann, link, id, note);
	await put(ann, link, id, { ...note, name: 'Anna' });
	assert.equal(await isDone(), true);
	for (const change of [{ text: 'Louder still' }, { at: 1.5 }]) {
		await put(ann, link, id, { ...note, ...change });
		assert.equal(await isDone(), false, JSON.stringify(change));
		await tick(owner, link, id);
		await put(ann, link, id, { ...note, ...change });
		assert.equal(await isDone(), true, JSON.stringify(change));
	}
	assert.equal((await tick(owner, link, id, 'DELETE')).status, 200);
	assert.equal(await isDone(), false);
	assert.deepEqual(await count(), [2, 2]);
	// It is kept, as everything of a note.
	await tick(owner, link, id);
	await restart(link.id);
	assert.equal(await isDone(), true);
});

test('who has the notes hears of a mix that came or went', async () => {
	const owner = makePerson();
	const link = await share(owner);
	const ann = makePerson();
	const ask = async (known) => {
		const answer = await get(ann, link, known && { 'If-None-Match': known });
		const tag = answer.headers.get('ETag');
		if (answer.status === 304) return { tag };
		return { tag, numbers: (await answer.json()).mixes.map(({ number }) => number) };
	};
	const { tag, numbers } = await ask();
	assert.deepEqual(numbers, [1]);
	const song = makeSong();
	const more = await make(owner, song, link);
	// Nobody hears of one that is only on its way.
	assert.deepEqual(await ask(tag), { tag });
	await send(owner, more, song.file);
	const then = await ask(tag);
	assert.deepEqual(then.numbers, [2, 1]);
	await owner('DELETE', `/api/v1/links/${link.id}/mixes/1`);
	assert.deepEqual((await ask(then.tag)).numbers, [2]);
});
