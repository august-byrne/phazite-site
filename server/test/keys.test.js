// SPDX-License-Identifier: AGPL-3.0-or-later
// Links' addresses, keys and networks.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findKey, getNetwork, makeID, readKey } from '../src/keys.ts';

const ask = (headers) => new Request('https://share.example/', { headers });

test('an ID is 16 letters and digits, each as likely as the next', () => {
	const counts = new Map();
	const ids = Array.from({ length: 5000 }, makeID);
	for (const id of ids) {
		assert.match(id, /^[A-Za-z0-9]{16}$/);
		for (const letter of id) counts.set(letter, (counts.get(letter) ?? 0) + 1);
	}
	assert.equal(new Set(ids).size, ids.length);
	assert.equal(counts.size, 62);
	// 80,000 letters, 1290 of each: 36 is one standard deviation.
	for (const [letter, count] of counts) assert.ok(Math.abs(count - 1290) < 250, `${letter} came ${count} times.`);
});

test('a key is kept as its SHA-256 alone', async () => {
	const key = 'k'.repeat(43);
	const { createHash } = await import('node:crypto');
	assert.equal(await readKey(ask({ Authorization: `Bearer ${key}` })), createHash('sha256').update(key).digest('hex'));
	assert.equal(await findKey(ask({})), undefined);
	await assert.rejects(readKey(ask({})), { reason: 'no_key' });
	const wrong = ['', key, 'Bearer', `Bearer ${key}k`, `Bearer ${key.slice(1)}`, `Digest ${key}`, `Bearer ${key.slice(1)}+`];
	for (const header of wrong) await assert.rejects(findKey(ask({ Authorization: header })), { reason: 'no_key' });
	// A browser that was given the password of whoever runs the server sends that with everything. It is no key.
	const password = ask({ Authorization: 'Basic bWU6cGFzc3dvcmQ=' });
	assert.equal(await findKey(password), undefined);
	await assert.rejects(readKey(password), { reason: 'no_key' });
});

test('a network is an address, or the start of a longer one, which a home has', () => {
	const networks = {
		'203.0.113.7': '203.0.113.7',
		'2001:db8:1:1234:3:4:5:6': '2001:db8:1:1200',
		'2001:DB8:1:12FF::9': '2001:db8:1:1200',
		'2001:0db8:0001:1200:0000:0000:0000:0001': '2001:db8:1:1200',
		'2001:db8:1:1300::': '2001:db8:1:1300',
		'2001:db8:1:12::': '2001:db8:1:0',
		'2001:db8::1': '2001:db8:0:0',
		'::1': '0:0:0:0',
		'2001:db8:1::': '2001:db8:1:0',
	};
	for (const [address, network] of Object.entries(networks))
		assert.equal(getNetwork(ask({ 'CF-Connecting-IP': address })), network);
	assert.equal(getNetwork(ask({})), '');
});
