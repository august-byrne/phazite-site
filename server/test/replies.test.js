// SPDX-License-Identifier: AGPL-3.0-or-later
// Replies to the notes on a link: whoever has it writes them, the song's owner too, and everyone sees which are theirs.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { make, makeKey, makeSong, startServer } from './share.js';

const server = await startServer();
const { askLink, makePerson, restart, share } = server;

const getAddress = (link, note, reply) => `/api/v1/links/${link.id}/notes/${note}/replies/${reply}`;
const reply = (ask, link, note, id, body) => ask('PUT', getAddress(link, note, id), { body });
const remove = (ask, link, note, id) => ask('DELETE', getAddress(link, note, id));
const put = (ask, link, id, note) => ask('PUT', `/api/v1/links/${link.id}/notes/${id}`, { body: note });
const removeNote = (ask, link, id) => ask('DELETE', `/api/v1/links/${link.id}/notes/${id}`);
const get = (ask, link, headers) => ask('GET', `/api/v1/links/${link.id}/notes`, { headers });
const getNotes = async (ask, link) => (await (await get(ask, link)).json()).notes;
const getReplies = async (ask, link, note) => (await getNotes(ask, link)).find(({ id }) => id === note).replies;
const getReason = async (response) => (await response.json()).error;
const count = async (link) => (await askLink(link.id, 'SELECT count(*) AS replies FROM replies'))[0].replies;
const getIDs = (replies) => replies.map(({ id }) => id);

/** A link with a note on it, by its ID, whose the link is, and who wrote the note. */
async function shareWithNote() {
	const [owner, ann, note] = [makePerson(), makePerson(), randomUUID()];
	const link = await share(owner);
	await put(ann, link, note, { at: 1, text: 'The snare is loud', name: 'Ann' });
	return { link, owner, ann, note };
}

/** Writes so many replies to a note, whoever that would be. */
async function fill(link, note, writer, count, text = 'x') {
	await askLink(
		link.id,
		`INSERT INTO replies (note, id, writer, text, name, made) SELECT ?1, value || '-by-' || ?2, ?2, ?4, '', 0 FROM (
			WITH RECURSIVE numbers (value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < ?3)
			SELECT value FROM numbers
		)`,
		...[note, writer, count, text]
	);
	await restart(link.id);
}

test('everyone with the link replies to a note, and sees who did and which are the song’s owner’s', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const ben = makePerson();
	assert.deepEqual(await getReplies(ann, link, note), []);
	const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
	const before = Date.now();
	const answer = await reply(ben, link, note, first, { text: 'I like it <b>loud</b>', name: 'Ben' });
	assert.equal(answer.status, 200);
	const { note: told } = await answer.json();
	assert.deepEqual([told.id, told.text, told.isMine], [note, 'The snare is loud', false]);
	const [{ made, ...rest }] = told.replies;
	assert.deepEqual(rest, { id: first, text: 'I like it <b>loud</b>', name: 'Ben', isMine: true, isFromOwner: false });
	assert.ok(made >= before && made <= Date.now());
	await reply(owner, link, note, second, { text: '2 dB down', name: 'Cleo' });
	await reply(ann, link, note, third, { text: 'Thanks' });

	// In the order they were written, each with whose it is, for whoever asks.
	const see = async (ask) =>
		(await getReplies(ask, link, note)).map(({ id, name, isMine, isFromOwner }) => [id, name, isMine, isFromOwner]);
	assert.deepEqual(await see(ann), [[first, 'Ben', false, false], [second, 'Cleo', false, true], [third, '', true, false]]);
	assert.deepEqual(await see(owner), [[first, 'Ben', false, false], [second, 'Cleo', true, true], [third, '', false, false]]);
	const nobody = makePerson({ key: null });
	assert.deepEqual((await see(nobody)).map(([, , isMine]) => isMine), [false, false, false]);
	assert.equal((await reply(nobody, link, note, randomUUID(), { text: 'No key' })).status, 401);
	assert.ok(!JSON.stringify(await getNotes(ben, link)).includes('writer'));
	// They are kept, as everything of a note, and what is asked of a note has them too.
	const all = await getReplies(ann, link, note);
	await restart(link.id);
	assert.deepEqual(await getReplies(ann, link, note), all);
	const { note: changed } = await (await put(ann, link, note, { at: 1, text: 'Loud snare', name: 'Ann' })).json();
	assert.deepEqual(changed.replies, all);
});

test('a reply is changed by who wrote it, and taken away by them or the song’s owner', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const ben = makePerson();
	const id = randomUUID();
	await reply(ben, link, note, id, { text: 'One', name: 'Ben' });
	const [{ made }] = await getReplies(ben, link, note);
	await reply(ben, link, note, id, { text: 'Two', name: 'Benny' });
	const now = { id, text: 'Two', name: 'Benny', made, isMine: true, isFromOwner: false };
	assert.deepEqual(await getReplies(ben, link, note), [now]);

	// Not even who wrote the note may.
	for (const answer of [
		await reply(ann, link, note, id, { text: 'Mine', name: 'Ann' }),
		await remove(ann, link, note, id),
		await reply(owner, link, note, id, { text: 'Not even the owner', name: '' }),
	]) {
		assert.equal(answer.status, 403);
		assert.equal(await getReason(answer), 'not_yours');
	}
	const nobody = makePerson({ key: null });
	assert.equal((await remove(nobody, link, note, id)).status, 401);
	assert.deepEqual(await getReplies(ben, link, note), [now]);

	assert.equal((await remove(ben, link, note, id)).status, 204);
	assert.deepEqual(await getReplies(ben, link, note), []);
	// Sent again, as after a lost answer.
	assert.equal((await remove(ben, link, note, id)).status, 204);
	await reply(ben, link, note, id, { text: 'Back', name: '' });
	assert.equal((await remove(owner, link, note, id)).status, 204);
	assert.deepEqual(await getReplies(ben, link, note), []);
	assert.equal(await count(link), 0);
});

test('a reply leaves a note as it is, ticked off or not', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const isDone = async () => (await getNotes(ann, link))[0].isDone;
	await reply(owner, link, note, randomUUID(), { text: 'On it', name: '' });
	assert.equal(await isDone(), false);
	await owner('PUT', `/api/v1/links/${link.id}/notes/${note}/done`);
	const { note: told } = await (await reply(ann, link, note, randomUUID(), { text: 'Thanks', name: '' })).json();
	assert.deepEqual([told.isDone, told.replies.length], [true, 2]);
	assert.equal(await isDone(), true);
	// One whose writer changes it is open again, and has its replies still.
	await put(ann, link, note, { at: 1, text: 'Still loud', name: 'Ann' });
	assert.equal(await isDone(), false);
	assert.equal((await getReplies(ann, link, note)).length, 2);
});

test('replies go with their note, and none comes to one that is gone', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const [other, id] = [randomUUID(), randomUUID()];
	await put(ann, link, other, { at: 2, text: 'Another', name: '' });
	// Under one ID there may be a reply to each.
	await reply(owner, link, note, id, { text: 'To the first', name: '' });
	await reply(ann, link, other, id, { text: 'To the other', name: '' });
	assert.equal((await removeNote(owner, link, note)).status, 204);
	const answer = await reply(owner, link, note, randomUUID(), { text: 'Too late', name: '' });
	assert.equal(answer.status, 410);
	assert.equal(await getReason(answer), 'note_gone');
	assert.equal((await remove(owner, link, note, id)).status, 204);
	assert.equal(await count(link), 1);
	assert.deepEqual((await getReplies(ann, link, other)).map(({ text }) => text), ['To the other']);
	// Its writer may send the note once more, but what the song's owner deleted with it stays gone.
	await put(ann, link, note, { at: 1, text: 'Back', name: '' });
	assert.deepEqual(await getReplies(ann, link, note), []);
	await restart(link.id);
	assert.deepEqual(await getReplies(ann, link, note), []);
});

test('who takes back that they deleted a note has the replies to it again', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const ben = makePerson();
	const [first, second] = [randomUUID(), randomUUID()];
	await reply(owner, link, note, first, { text: '2 dB down', name: 'Cleo' });
	await reply(ben, link, note, second, { text: 'I liked it', name: 'Ben' });
	const [before] = await getNotes(ann, link);
	for (const isAsleep of [false, true]) {
		assert.equal((await removeNote(ann, link, note)).status, 204);
		if (isAsleep) await restart(link.id);
		// Until then nobody sees anything of it, nor can they make it theirs.
		assert.deepEqual(await getNotes(owner, link), []);
		assert.deepEqual(await askLink(link.id, 'SELECT * FROM notes'), []);
		assert.equal((await reply(owner, link, note, randomUUID(), { text: 'Too late', name: '' })).status, 410);
		const taken = await put(ben, link, note, { at: 1, text: 'What they answered', name: '' });
		assert.equal(taken.status, 403);
		assert.equal(await getReason(taken), 'not_yours');
		await put(ann, link, note, { at: 1, text: before.text, name: 'Ann' });
		assert.deepEqual(await getNotes(ann, link), [before]);
	}
	// Whoever wrote a reply can still delete it meanwhile.
	await removeNote(ann, link, note);
	assert.equal((await remove(ben, link, note, second)).status, 204);
	await put(ann, link, note, { at: 1, text: 'Back', name: '' });
	assert.deepEqual((await getReplies(ann, link, note)).map(({ id }) => id), [first]);
});

test('a note and a reply that someone deleted both come back as they were, whichever went first', async () => {
	for (const isNoteFirst of [true, false]) {
		const { link, owner, ann, note } = await shareWithNote();
		const [other, mine] = [randomUUID(), randomUUID()];
		await put(owner, link, other, { at: 2, text: 'And this?', name: 'Cleo' });
		await reply(owner, link, note, randomUUID(), { text: '2 dB down', name: 'Cleo' });
		await reply(ann, link, other, mine, { text: 'Nice', name: 'Ann' });
		await reply(owner, link, other, randomUUID(), { text: 'Thanks', name: 'Cleo' });
		const before = await getNotes(ann, link);
		const deletions = [() => removeNote(ann, link, note), () => remove(ann, link, other, mine)];
		for (const remove of isNoteFirst ? deletions : deletions.reverse()) assert.equal((await remove()).status, 204);
		await restart(link.id);
		assert.deepEqual((await getNotes(ann, link)).map(({ id, replies }) => [id, replies.length]), [[other, 1]]);
		await put(ann, link, note, { at: 1, text: 'The snare is loud', name: 'Ann' });
		await reply(ann, link, other, mine, { text: 'Nice', name: 'Ann' });
		assert.deepEqual(await getNotes(ann, link), before);
	}
});

test('who deletes a note, and then their own reply to it, has the note back with the others’', async () => {
	const { link, ann, note } = await shareWithNote();
	const [mine, theirs] = [randomUUID(), randomUUID()];
	await reply(makePerson(), link, note, theirs, { text: 'I like it', name: 'Ben' });
	await reply(ann, link, note, mine, { text: 'Really?', name: 'Ann' });
	await removeNote(ann, link, note);
	assert.equal((await remove(ann, link, note, mine)).status, 204);
	assert.equal((await put(ann, link, note, { at: 1, text: 'Back', name: 'Ann' })).status, 200);
	assert.deepEqual(getIDs(await getReplies(ann, link, note)), [theirs]);
	// And then that reply, too.
	await reply(ann, link, note, mine, { text: 'Really?', name: 'Ann' });
	assert.deepEqual(getIDs(await getReplies(ann, link, note)), [theirs, mine]);
});

test('what someone deleted last nobody else can write under its ID, and once it is back, nothing says that it had gone', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const [eve, id] = [makePerson(), randomUUID()];
	const removed = () => askLink(link.id, 'SELECT kind, note, reply FROM removed ORDER BY kind');
	await reply(ann, link, note, id, { text: 'One', name: '' });
	await remove(ann, link, note, id);
	await removeNote(ann, link, note);
	assert.deepEqual(await removed(), [{ kind: 'note', note, reply: '' }, { kind: 'reply', note, reply: id }]);
	const taken = await put(eve, link, note, { at: 1, text: 'Mine now', name: '' });
	assert.deepEqual([taken.status, await getReason(taken)], [403, 'not_yours']);
	assert.equal((await put(ann, link, note, { at: 1, text: 'Back', name: '' })).status, 200);
	assert.deepEqual(await removed(), [{ kind: 'reply', note, reply: id }]);
	const replied = await reply(eve, link, note, id, { text: 'Mine now', name: '' });
	assert.deepEqual([replied.status, await getReason(replied)], [403, 'not_yours']);
	assert.equal((await reply(ann, link, note, id, { text: 'One', name: '' })).status, 200);
	assert.deepEqual(await removed(), []);
	// What the song's owner deletes is kept for nobody.
	await removeNote(owner, link, note);
	assert.deepEqual(await removed(), []);
	assert.equal((await put(eve, link, note, { at: 1, text: 'Another', name: '' })).status, 200);
});

test('of the notes that someone deleted, only the last comes back as it was', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const [other, first, second] = [randomUUID(), randomUUID(), randomUUID()];
	await put(ann, link, other, { at: 2, text: 'Another', name: '' });
	await reply(owner, link, note, first, { text: 'To the first', name: '' });
	await reply(owner, link, other, second, { text: 'To the other', name: '' });
	await removeNote(ann, link, note);
	await removeNote(ann, link, other);
	// Of the note before that nothing is left.
	assert.deepEqual(await askLink(link.id, 'SELECT id FROM replies'), [{ id: second }]);
	await put(ann, link, note, { at: 1, text: 'Back', name: '' });
	await put(ann, link, other, { at: 2, text: 'Back too', name: '' });
	assert.deepEqual(await getReplies(ann, link, note), []);
	assert.deepEqual(getIDs(await getReplies(ann, link, other)), [second]);
	// One that is there again keeps its replies, whatever its writer deletes next.
	await removeNote(ann, link, note);
	assert.deepEqual(getIDs(await getReplies(ann, link, other)), [second]);
	// What the song's owner deletes, its writer doesn't get back, not even as the last they had deleted themselves.
	await removeNote(ann, link, other);
	await put(ann, link, other, { at: 2, text: 'Back', name: '' });
	await removeNote(owner, link, other);
	await put(ann, link, other, { at: 2, text: 'Back again', name: '' });
	assert.deepEqual(await getReplies(ann, link, other), []);
});

test('a reply that is back stands where it was', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const [first, second] = [randomUUID(), randomUUID()];
	await reply(ann, link, note, first, { text: 'How is it now?', name: '' });
	await reply(owner, link, note, second, { text: 'Better', name: '' });
	const before = await getReplies(ann, link, note);
	await remove(ann, link, note, first);
	await restart(link.id);
	assert.deepEqual((await getReplies(ann, link, note)).map(({ id }) => id), [second]);
	await reply(ann, link, note, first, { text: 'How is it now?', name: '' });
	assert.deepEqual(await getReplies(ann, link, note), before);
});

test('who deletes one reply after another takes nobody else’s along', async () => {
	const { link, ann, note } = await shareWithNote();
	const [ben, other] = [makePerson(), randomUUID()];
	await put(ben, link, other, { at: 2, text: 'Another', name: '' });
	const [first, bens, second] = [randomUUID(), randomUUID(), randomUUID()];
	await reply(ann, link, note, first, { text: 'First', name: '' });
	await reply(ben, link, note, bens, { text: 'Mine', name: '' });
	await reply(ann, link, other, second, { text: 'Second', name: '' });
	await remove(ann, link, note, first);
	await remove(ann, link, other, second);
	assert.deepEqual(getIDs(await getReplies(ann, link, note)), [bens]);
	await restart(link.id);
	assert.deepEqual(getIDs(await getReplies(ann, link, note)), [bens]);
});

test('what the song’s owner deletes of someone’s doesn’t take the place of what they deleted themselves', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
	for (const id of [first, second, third]) await reply(ann, link, note, id, { text: 'Words', name: '' });
	await remove(ann, link, note, first);
	await remove(owner, link, note, second);
	await reply(ann, link, note, first, { text: 'Words', name: '' });
	assert.deepEqual(getIDs(await getReplies(ann, link, note)), [first, third]);
});

test('replies go with their link, at once', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	await reply(owner, link, note, randomUUID(), { text: 'One', name: '' });
	// Something of a mix whose sound never came stays for an hour, but nothing of what people wrote.
	await make(owner, makeSong(), link);
	const gone = randomUUID();
	await put(ann, link, gone, { at: 1, text: 'Deleted', name: '' });
	await removeNote(ann, link, gone);
	await owner('DELETE', `/api/v1/links/${link.id}`);
	assert.equal((await get(ann, link)).status, 404);
	assert.equal((await reply(ann, link, note, randomUUID(), { text: 'Two', name: '' })).status, 404);
	assert.equal((await remove(ann, link, note, randomUUID())).status, 404);
	for (const table of ['notes', 'replies', 'removed'])
		assert.deepEqual(await askLink(link.id, `SELECT * FROM ${table}`), [], table);
});

test('who has the notes as they are hears of each reply once', async () => {
	const { link, ann, note } = await shareWithNote();
	const ben = makePerson();
	const id = randomUUID();
	const again = async (known) => (await get(ann, link, { 'If-None-Match': known })).status;
	for (const change of [
		() => reply(ben, link, note, id, { text: 'One', name: '' }),
		() => reply(ben, link, note, id, { text: 'Two', name: '' }),
		() => reply(ben, link, note, id, { text: 'Two', name: 'Ben' }),
		() => remove(ben, link, note, id),
	]) {
		const known = (await get(ann, link)).headers.get('ETag');
		assert.equal(await again(known), 304);
		await change();
		assert.equal(await again(known), 200);
		// Asked for again, as after an answer that got lost, it is nothing new for anyone.
		const then = (await get(ann, link)).headers.get('ETag');
		await change();
		assert.equal(await again(then), 304);
	}
});

test('a reply that makes no sense isn’t taken', async () => {
	const { link, ann, note } = await shareWithNote();
	for (const [body, status] of [
		[{ text: '', name: '' }, 400],
		[{ text: ' \n ', name: '' }, 400],
		[{ name: 'Ann' }, 400],
		[{ text: 5, name: '' }, 400],
		[{ text: 'x', name: 5 }, 400],
		[{ text: 'x'.repeat(2001), name: '' }, 413],
		[{ text: 'x', name: 'x'.repeat(61) }, 413],
		[{ text: 'x'.repeat(20_000), name: '' }, 413],
	])
		assert.equal((await reply(ann, link, note, randomUUID(), body)).status, status, JSON.stringify(body).slice(0, 60));
	assert.equal((await reply(ann, link, note, 'short', { text: 'x', name: '' })).status, 404);
	assert.deepEqual(await getReplies(ann, link, note), []);
	const longest = { text: `${'Ж'.repeat(1999)}\n`.padEnd(2000, 'x'), name: 'Ж'.repeat(60) };
	assert.equal((await reply(ann, link, note, randomUUID(), longest)).status, 200);
});

test('a link takes so many replies, and so many from one listener', async () => {
	const link = await share(makePerson());
	const note = randomUUID();
	await put(makePerson(), link, note, { at: 1, text: 'One', name: '' });
	const ann = makePerson({ key: makeKey() });
	const first = randomUUID();
	await reply(ann, link, note, first, { text: 'First', name: '' });
	const [{ writer }] = await askLink(link.id, 'SELECT writer FROM replies');
	await fill(link, note, writer, 499);
	const answer = await reply(ann, link, note, randomUUID(), { text: 'One too many', name: '' });
	assert.equal(answer.status, 409);
	assert.equal(await getReason(answer), 'too_many');
	// One that is there can still change, and others have room.
	assert.equal((await reply(ann, link, note, first, { text: 'Changed', name: '' })).status, 200);
	const ben = makePerson();
	assert.equal((await reply(ben, link, note, randomUUID(), { text: 'Mine', name: '' })).status, 200);
	await fill(link, note, 'someone', 499);
	assert.equal((await reply(ben, link, note, randomUUID(), { text: 'One too many', name: '' })).status, 409);
	assert.equal((await getReplies(ben, link, note)).length, 1000);
	// Notes have room nonetheless.
	assert.equal((await put(ann, link, randomUUID(), { at: 1, text: 'A note', name: '' })).status, 200);
});

test('replies take their room from what was set aside for the notes', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const first = randomUUID();
	await reply(ann, link, note, first, { text: 'First', name: '' });
	// Larger than a reply may be, as that fills it with thirty of them.
	await fill(link, note, 'someone', 32, 'x'.repeat(20_000));
	const write = async (id) => (await reply(ann, link, note, id, { text: 'One too many', name: '' })).status;
	for (const id of [first, randomUUID()]) assert.equal(await write(id), 409);
	assert.equal((await put(ann, link, randomUUID(), { at: 1, text: 'One too many', name: '' })).status, 409);
	// What is taken away gives its room back.
	for (let number = 1; number <= 6; ++number)
		assert.equal((await remove(owner, link, note, `${number}-by-someone`)).status, 204);
	assert.equal(await write(randomUUID()), 200);
});

test('the replies to a note that is gone don’t count, and come back with it', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const other = randomUUID();
	await put(makePerson(), link, other, { at: 2, text: 'Another', name: '' });
	for (const writer of ['someone', 'another']) await fill(link, note, writer, 500);
	const write = async () => (await reply(owner, link, other, randomUUID(), { text: 'Done', name: '' })).status;
	assert.equal(await write(), 409);
	await removeNote(ann, link, note);
	assert.equal(await write(), 200);
	await put(ann, link, note, { at: 1, text: 'Back', name: '' });
	assert.equal((await getReplies(ann, link, note)).length, 1000);
});

test('what people deleted stays for them where it wouldn’t make room enough', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const [ben, other, answer] = [makePerson(), randomUUID(), randomUUID()];
	await put(ben, link, other, { at: 2, text: 'Another', name: '' });
	await reply(ben, link, note, answer, { text: 'Mine', name: '' });
	await fill(link, other, 'someone', 32, 'x'.repeat(20_000));
	await removeNote(ann, link, note);
	assert.equal((await put(ben, link, randomUUID(), { at: 1, text: 'One too many', name: '' })).status, 409);
	assert.equal((await reply(ben, link, other, randomUUID(), { text: 'One too many', name: '' })).status, 409);
	// Now there is.
	for (let number = 1; number <= 6; ++number) await remove(owner, link, other, `${number}-by-someone`);
	assert.equal((await put(ann, link, note, { at: 1, text: 'Back', name: '' })).status, 200);
	assert.deepEqual(getIDs(await getReplies(ann, link, note)), [answer]);
});

test('what people deleted stays for them where there are too many others for one more', async () => {
	const { link, owner, ann, note } = await shareWithNote();
	const [other, answer] = [randomUUID(), randomUUID()];
	await put(owner, link, other, { at: 2, text: 'Another', name: '' });
	await reply(owner, link, note, answer, { text: 'Mine', name: '' });
	// Too much for the link while they are there, which these alone aren't.
	await fill(link, note, 'someone', 10, 'x'.repeat(20_000));
	for (const writer of ['someone', 'another']) await fill(link, other, writer, 500, 'x'.repeat(300));
	await askLink(
		link.id,
		`INSERT INTO notes (id, writer, mix, version, at, bar, text, name, made)
			SELECT value || '-by-someone', 'someone', 1, 'Mix', 1, 1, '', '', 0 FROM (
				WITH RECURSIVE numbers (value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < 499)
				SELECT value FROM numbers
			)`
	);
	await restart(link.id);
	await removeNote(ann, link, note);
	assert.equal((await reply(owner, link, other, randomUUID(), { text: 'One too many', name: '' })).status, 409);
	assert.equal((await getNotes(owner, link)).length, 500);
	assert.equal((await put(owner, link, randomUUID(), { at: 1, text: 'One too many', name: '' })).status, 409);
	assert.equal(await count(link), 1011);
	// There would have been room for a change of one that is there.
	assert.equal((await put(owner, link, other, { at: 2, text: 'Changed', name: '' })).status, 200);
	assert.equal(await count(link), 1000);
});

test('what makes room for a reply that is back doesn’t take its place from it', async () => {
	const { link, ann, note } = await shareWithNote();
	const [ben, other, first, second] = [makePerson(), randomUUID(), randomUUID(), randomUUID()];
	await put(ben, link, other, { at: 2, text: 'Another', name: '' });
	await reply(ann, link, note, first, { text: 'First', name: '' });
	await reply(ben, link, note, second, { text: 'Second', name: '' });
	await fill(link, other, 'someone', 32, 'x'.repeat(20_000));
	await remove(ann, link, note, first);
	await removeNote(ben, link, other);
	assert.equal((await reply(ann, link, note, first, { text: 'First', name: '' })).status, 200);
	assert.deepEqual(getIDs(await getReplies(ann, link, note)), [first, second]);
	assert.equal(await count(link), 2);
});

test('what people deleted makes room for what others write', async () => {
	const { link, ann, note } = await shareWithNote();
	const [ben, other] = [makePerson(), randomUUID()];
	await put(ben, link, other, { at: 2, text: 'Another', name: '' });
	const write = async (ask, id, text) => (await put(ask, link, id, { at: 2, text, name: '' })).status;
	const kept = async () =>
		(await askLink(link.id, `SELECT (SELECT count(*) FROM replies) AS replies, (SELECT count(*) FROM removed) AS removed`))[0];
	await fill(link, note, 'someone', 320, 'x'.repeat(2000));
	assert.equal(await write(ben, other, 'One'), 409);
	await removeNote(ann, link, note);
	// Who wants the note itself back while there is no room for it loses nothing of it by that.
	assert.equal(await write(ann, note, 'Back'), 409);
	assert.deepEqual(await kept(), { replies: 320, removed: 1 });
	assert.equal(await write(ben, other, 'One'), 200);
	assert.deepEqual(await kept(), { replies: 0, removed: 0 });
	assert.equal(await write(ann, note, 'Back'), 200);
	assert.deepEqual(await getReplies(ann, link, note), []);
	// So does what thousands of keys leave behind.
	await askLink(
		link.id,
		`INSERT INTO removed (writer, kind, note, reply, made) SELECT hex(randomblob(32)), 'note', hex(randomblob(16)), '', 0 FROM (
			WITH RECURSIVE numbers (value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < 7000)
			SELECT value FROM numbers
		)`
	);
	await restart(link.id);
	assert.equal(await write(ben, other, 'Two'), 200);
	assert.deepEqual(await kept(), { replies: 0, removed: 0 });
});
