// SPDX-License-Identifier: AGPL-3.0-or-later
// Links' addresses, the keys that say whose a link or a note is, and the network a request comes from.

import { Refusal } from './refusal.ts';

const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const idLength = 16;

/** A link's ID, which nobody finds by trying: there are more than 10^28. */
export function makeID() {
	let id = '';
	while (id.length < idLength) {
		// Bytes from 248 on would make the first letters likelier.
		for (const byte of crypto.getRandomValues(new Uint8Array(2 * idLength)))
			if (byte < 4 * letters.length) id += letters[byte % letters.length];
	}
	return id.slice(0, idLength);
}

/** The SHA-256 of the key a request has, which is all the server ever keeps of one. */
export async function readKey(request: Request) {
	const key = await findKey(request);
	if (!key) throw new Refusal('no_key', 'The request needs the header "Authorization: Bearer <key>".');
	return key;
}

/** The same, or undefined for a request without one. The password of whoever runs the server (owner.ts) is none, which their
browser sends with everything. */
export async function findKey(request: Request) {
	const header = request.headers.get('Authorization');
	if (header === null || /^Basic /i.test(header)) return undefined;
	const key = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header)?.[1];
	if (!key) throw new Refusal('no_key', 'A key is 32 random bytes, written as base64url: 43 letters.');
	const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
	return new Uint8Array(hash).toHex();
}

/** The network a request comes from: its address, or the first 56 bits of a longer one (IPv6), as a home often has all
that begin with the same. */
export function getNetwork(request: Request) {
	const address = request.headers.get('CF-Connecting-IP') ?? '';
	if (!address.includes(':')) return address;
	const [start = '', end] = address.split('::');
	const groups = start.split(':').filter(Boolean);
	const after = (end ?? '').split(':').filter(Boolean);
	const missing = end === undefined ? 0 : Math.max(8 - groups.length - after.length, 0);
	return [...groups, ...Array<string>(missing).fill('0'), ...after]
		.slice(0, 4)
		.map((group, index) => (Number.parseInt(group, 16) & (index === 3 ? 0xff00 : 0xffff)).toString(16))
		.join(':');
}
