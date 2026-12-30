// SPDX-License-Identifier: AGPL-3.0-or-later
// Whoever runs this server, known by the password they set in Cloudflare's dashboard (OWNER_KEY). The browser asks for it.

import { limits } from './limits.ts';
import { Refusal } from './refusal.ts';

declare global {
	interface Env {
		/** Set by hand in Cloudflare's dashboard, as a secret: what opens the pages that nobody else sees. */
		OWNER_KEY?: string;
	}
}

/** Refuses everyone else. A password that was pasted easily has a space or a line's end with it, which don't count. */
export async function checkOwner(request: Request, env: Env) {
	const own = env.OWNER_KEY?.trim() ?? '';
	if (own.length < limits.shortestOwnerKey)
		throw new Refusal('no_password', `OWNER_KEY is not set, or has fewer than ${limits.shortestOwnerKey} letters.`);
	const given = readPassword(request)?.trim();
	if (given === undefined || !(await isSame(given, own)))
		throw new Refusal('not_owner', 'This is for whoever runs the server.');
}

/** The password that a browser sends, with whatever name was typed beside it. */
function readPassword(request: Request) {
	const written = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
	if (!written) return undefined;
	try {
		const text = new TextDecoder().decode(Uint8Array.fromBase64(written));
		return text.slice(text.indexOf(':') + 1);
	} catch {
		return undefined;
	}
}

/** Whether both are the same, in a time that doesn't tell how much of them is. */
async function isSame(a: string, b: string) {
	const [first, second] = await Promise.all(
		[a, b].map((text) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
	);
	return crypto.subtle.timingSafeEqual(first!, second!);
}
