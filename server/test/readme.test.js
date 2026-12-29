// SPDX-License-Identifier: AGPL-3.0-or-later
// What README.md says to whoever writes a program that asks the server: the song it shows, and why a request is refused.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { statuses } from '../src/refusal.ts';
import { readSong, readSound } from '../src/song.ts';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('its song is one the server takes', () => {
	const [, example] = /```json\n(.*?)```/s.exec(readme);
	const { sound, ...song } = JSON.parse(example.replace(/<64 [^>]*>/, 'a1'.repeat(32)));
	assert.deepEqual(readSong(song), song);
	assert.deepEqual(readSound(sound), { ...sound });
});

test('it has every reason for a refusal, with its status', () => {
	const rows = [...readme.matchAll(/^\| (\d{3}) \| (.*?) \|/gm)];
	const told = rows.flatMap(([, status, words]) =>
		[...words.matchAll(/`(\w+)`/g)].map(([, word]) => [word, Number(status)])
	);
	assert.deepEqual(Object.fromEntries(told), { ...statuses });
});
