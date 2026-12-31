// SPDX-License-Identifier: AGPL-3.0-or-later
// The songs' sound, a file for each mix and one for its stems: how it comes in, and is looked at before anyone hears it,
// how it goes out, in the parts that a player asks for, and that none stays longer than its mix.

import { answer } from './answers.ts';
import { makeID } from './keys.ts';
import type { ExpectedSound, StoredSound } from './link.ts';
import { measureSound, NotOpus } from './opus.ts';
import { Refusal } from './refusal.ts';

/** How much longer or shorter than its song a sound may be, in seconds: the listening page goes to a place up to so much
before the song's end, and a sound that hasn't got that can't be played from there. */
const leeway = 0.1;
const contentType = 'audio/mp4';
const day = 24 * 60 * 60_000;

/** Makes the name that a file of a new mix is to have in the bucket. The files are in folders by the day their mixes
end. No other file has the same one, and nobody is told it (checkSound() says why). */
export function makeSoundPlace(link: string, ends: number) {
	return `until/${getDay(ends)}/${link}-${makeID()}.m4a`;
}

/** Stores the sound a request brings, if it is the one that was announced, and is Opus. */
export async function storeSound(request: Request, env: Env, sound: ExpectedSound) {
	const { place, sha256 } = sound;
	try {
		// Straight from one to the other: none of it goes through the server's own hands.
		await env.SONGS.put(place, request.body, { sha256, httpMetadata: { contentType } });
	} catch (error) {
		// The bucket's number for a file with another checksum.
		if (String(error).includes('(10037)')) throw new Refusal('not_the_sound', 'The file has another SHA-256.');
		throw error;
	}
	try {
		await checkSound(env, sound);
	} catch (error) {
		// Not if it couldn't be looked at: the same sound may have been sent twice, and be heard already.
		if (error instanceof Refusal) await env.SONGS.delete(place);
		throw error;
	}
}

async function checkSound(env: Env, { place, bytes, sha256, seconds, tracks }: ExpectedSound) {
	// Where to look at it hangs on its place too, which was made only once the file was announced. If its maker knew, there
	// could be anything everywhere else. The same file for the same mix gets the same answer each time.
	const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${place} ${sha256}`));
	const places = Array.from(new Uint32Array(hash), (number) => number / 2 ** 32);
	const read = async (start: number, end: number) => {
		const piece = await env.SONGS.get(place, { range: { offset: start, length: end - start } });
		if (!piece) throw new Error('The bucket has lost a sound.');
		return new Uint8Array(await piece.arrayBuffer());
	};
	let lengths: number[];
	try {
		lengths = await measureSound(read, bytes, places, tracks);
	} catch (error) {
		if (error instanceof NotOpus) throw new Refusal('not_opus', error.message);
		throw error;
	}
	const other = lengths.find((length) => Math.abs(length - seconds) > leeway);
	if (other !== undefined)
		throw new Refusal('not_the_sound', `The sound is ${other.toFixed(3)} seconds long, not ${seconds.toFixed(3)}.`);
}

/** Answers with a sound, or with the part of it that is asked for. */
export async function sendSound(request: Request, env: Env, { place, bytes, sha256 }: StoredSound) {
	const tag = `"${sha256.slice(0, 32)}"`;
	const headers = {
		'Accept-Ranges': 'bytes',
		'Cache-Control': 'private, max-age=86400',
		'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
		'Content-Type': contentType,
		ETag: tag,
	};
	if (request.headers.get('If-None-Match') === tag) return answer(null, 304, headers);

	const condition = request.headers.get('If-Range');
	const canBePart = request.method === 'GET' && (condition === null || condition === tag);
	const part = canBePart ? readRange(request.headers.get('Range'), bytes) : undefined;
	if (part === 'outside') return answer(null, 416, { ...headers, 'Content-Range': `bytes */${bytes}` });

	const { offset, length } = part ?? { offset: 0, length: bytes };
	let body: ReadableStream | null = null;
	if (request.method !== 'HEAD') {
		const file = await env.SONGS.get(place, { range: { offset, length } });
		if (!file) throw new Refusal('not_found', 'The sound is not there.');
		body = file.body.pipeThrough(new FixedLengthStream(length));
	}
	const range = { 'Content-Range': `bytes ${offset}-${offset + length - 1}/${bytes}` };
	return answer(body, part ? 206 : 200, { ...headers, ...(part && range), 'Content-Length': String(length) });
}

/** Deletes the sounds of the days that are over by a day and more. Their links have done so already, but should one ever
fail, a mix that is gone for everyone doesn't stay here. */
export async function sweepSounds(env: Env, now: number) {
	const { delimitedPrefixes } = await env.SONGS.list({ prefix: 'until/', delimiter: '/' });
	const last = `until/${getDay(now - day)}/`;
	for (const folder of delimitedPrefixes.filter((folder) => folder < last)) {
		const { objects } = await env.SONGS.list({ prefix: folder });
		await env.SONGS.delete(objects.map(({ key }) => key));
	}
}

/** The one part of a file this size that a header asks for. A header that asks for more parts, or for none that makes
sense, is as good as none, and one that asks for what is after the end asks for nothing there is. */
export function readRange(header: string | null, bytes: number) {
	const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '') ?? [];
	if (first === undefined || last === undefined || (!first && !last)) return undefined;
	const start = first ? Number(first) : Math.max(bytes - Number(last), 0);
	const end = first && last ? Math.min(Number(last), bytes - 1) : bytes - 1;
	if (first && last && Number(last) < start) return undefined;
	if (start >= bytes) return 'outside';
	return { offset: start, length: end - start + 1 };
}

function getDay(time: number) {
	return new Date(time).toISOString().slice(0, 10);
}
