// SPDX-License-Identifier: AGPL-3.0-or-later
// What an earlier version of the server wrote is brought up to date by this one: links that people have sent go on
// working, and so does the desk, of which there is only one.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { steps as deskSteps } from '../src/desk-tables.ts';
import { steps as linkSteps } from '../src/link-tables.ts';
import { makeKey, makeSong, startServer } from './share.js';

const { askDesk, askLink, env, getFiles, getTables, makePerson, restart, restartDesk, share } = await startServer();
const day = 24 * 60 * 60_000;

/** Makes the tables of a database as they were after so many steps, with nothing in them. */
async function goBack(ask, steps, taken) {
	const there = await ask("SELECT name FROM sqlite_master WHERE type = 'table'");
	for (const { name } of there.filter(({ name }) => !name.startsWith('_'))) await ask(`DROP TABLE ${name}`);
	await ask('CREATE TABLE steps (taken INTEGER NOT NULL)');
	for (const step of steps.slice(0, taken)) await ask(step);
	await ask('INSERT INTO steps VALUES (?)', taken);
}

test('a link that had one song has it as its first mix, with its notes', async () => {
	const key = makeKey();
	const owner = createHash('sha256').update(key).digest('hex');
	const id = 'A'.repeat(16);
	const place = `until/2030-01-01/${id}.m4a`;
	const { body, file } = makeSong({ seconds: 8, mix: 'First mix' });
	const { title, version, seconds, sound, ...rest } = body;
	const [made, ends] = [Date.now() - day, Date.now() + 29 * day];

	await goBack(askDesk, deskSteps, 1);
	const book = 'INSERT INTO links VALUES (?, ?, ?, ?, ?, ?, ?)';
	await askDesk(book, id, owner, title, version.name, sound.bytes, made, ends);
	await askDesk(book, 'another', 'someone', 'Another', 'Mix', 1000, made, ends);
	await restartDesk();
	await env.SONGS.put(place, file);
	const ask = (query, ...values) => askLink(id, query, ...values);
	await goBack(ask, linkSteps, 1);
	const facts = [id, owner, title, version.name, version.date, seconds, sound.bytes, sound.sha256, place, made, ends];
	await ask(`INSERT INTO link VALUES (1, ${facts.map(() => '?').join(', ')}, ?, NULL, 7, ?)`, ...facts, made, JSON.stringify(rest));
	await ask("INSERT INTO notes VALUES ('the-first', 'ann', 5, 'Louder', 'Ann', 3), ('the-second', 'ben', 1, 'Nice', '', 4)");
	await restart(id);

	const someone = makePerson({ key });
	const { notes, openNotes, mixes } = await (await someone('GET', `/api/v1/links/${id}`)).json();
	assert.deepEqual([notes, openNotes], [2, 2]);
	const only = { number: 1, title, version: 'First mix', bytes: file.length, made, ends, stems: 0 };
	assert.deepEqual(mixes, [{ ...only, isReady: true, missing: [] }]);
	assert.equal((await someone('GET', `/s/${id}`)).status, 200);
	assert.ok(Buffer.from(await (await someone('GET', `/s/${id}/1.m4a`)).arrayBuffer()).equals(file));
	// Whoever has the notes as they were hears that there is more to them now.
	const known = { headers: { 'If-None-Match': '"7"' } };
	assert.equal((await makePerson({ key: null })('GET', `/api/v1/links/${id}/notes`, known)).status, 200);
	const told = await (await someone('GET', `/api/v1/links/${id}/notes`)).json();
	const tell = ({ made, text, name, isMine, ...note }) => note;
	const same = { mix: 1, version: 'First mix', stem: '', isDone: false, replies: [] };
	assert.deepEqual(told.notes.map(tell), [
		{ id: 'the-second', at: 1, bar: 1.5, ...same },
		{ id: 'the-first', at: 5, bar: 3.5, ...same },
	]);
	const reply = `/api/v1/links/${id}/notes/the-first/replies/the-reply`;
	const { note } = await (await someone('PUT', reply, { body: { text: 'Done', name: '' } })).json();
	assert.deepEqual(note.replies.map(({ text, isFromOwner }) => [text, isFromOwner]), [['Done', true]]);
	assert.deepEqual(await askDesk('SELECT links, bytes FROM totals'), [{ links: 2, bytes: file.length + 1000 }]);

	// It takes a new mix like any other, and goes with all it has.
	const link = await share(someone, makeSong(), { id });
	assert.equal(link.mix, 2);
	const { links } = await (await someone('GET', '/api/v1/links')).json();
	assert.deepEqual(links.map(({ id, mixes }) => [id, mixes.map(({ number }) => number)]), [[id, [2, 1]]]);
	assert.equal((await someone('DELETE', `/api/v1/links/${id}`)).status, 204);
	assert.deepEqual(await getTables(id), []);
	assert.deepEqual(await getFiles(id), []);
	assert.deepEqual(await askDesk('SELECT links, bytes FROM totals'), [{ links: 1, bytes: 1000 }]);
});
