// SPDX-License-Identifier: AGPL-3.0-or-later
// What README.md says to whoever writes a program that asks the server: the song and the day's numbers it shows, the
// addresses, and why a request is refused.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { statuses } from '../src/refusal.ts';
import { readUsage } from '../src/day.ts';
import { readSong, readSound, readStems } from '../src/song.ts';
import { startServer } from './share.js';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const examples = [...readme.matchAll(/```json\n(.*?)```/gs)].map(([, example]) => example);

test('its song is one the server takes, and so are the stems', () => {
	const [{ sound, ...song }, { stems, ...others }] = examples
		.slice(0, 2)
		.map((example) => JSON.parse(example.replace(/<64 [^>]*>/, 'a1'.repeat(32))));
	assert.deepEqual(readSong(song), song);
	assert.deepEqual(readSound(sound), { ...sound });
	assert.deepEqual(readStems(stems), stems);
	assert.deepEqual(others, {});
});

test("its day's numbers are some the server takes, all of them", () => {
	const day = JSON.parse(examples[2]);
	assert.deepEqual(readUsage(day, Date.parse('2026-12-31')), day);
	assert.equal(examples.length, 3);
});

test('it has every reason for a refusal, with its status', () => {
	const rows = [...readme.matchAll(/^\| (\d{3}) \| (.*?) \|/gm)];
	const told = rows.flatMap(([, status, words]) =>
		[...words.matchAll(/`(\w+)`/g)].map(([, word]) => [word, Number(status)])
	);
	assert.deepEqual(Object.fromEntries(told), { ...statuses });
});

test('it has every address for programs, with its methods', async () => {
	const { makePerson, share } = await startServer();
	const ask = makePerson();
	const link = await share(ask);
	// Where a mix's files go is what the server answers.
	const told = { '/api/v1/links/<id>/mixes/<n>/sound': ['PUT'], '/api/v1/links/<id>/mixes/<n>/stems': ['PUT'] };
	for (const [, method, address] of readme.matchAll(/^\| `([A-Z]+) (\/api\/.*?)` \|/gm)) (told[address] ??= []).push(method);
	for (const [address, methods] of Object.entries(told)) {
		const place = address
			.replace('<id>', link.id)
			.replace('<n>', '1')
			.replace(/<(note|reply)>/g, '12345678');
		const answer = await ask('PATCH', place);
		assert.equal(answer.status, 405, address);
		const [, words] = /takes (.*)\.$/.exec((await answer.json()).message);
		assert.deepEqual(words.split(' and ').sort(), methods.sort(), address);
	}
	const routes = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8').matchAll(/^\t\[.\/api\//gm);
	assert.equal(Object.keys(told).length, [...routes].length);
});
