// SPDX-License-Identifier: AGPL-3.0-or-later
// Phazite's sharing server. Phazite sends a song's sound and gets a link for it; whoever has the link hears the song in
// a browser and leaves notes on it. README.md says what each address does.

import { answerJSON } from './answers.ts';
import { readFields, readText } from './check.ts';
import type { Desk } from './desk.ts';
import { findKey, getNetwork, makeID, readKey } from './keys.ts';
import type { Link } from './link.ts';
import { limits } from './limits.ts';
import { readNote, readReport } from './note.ts';
import { showPage, showReportForm, showSong, showTrouble } from './pages.ts';
import { type Reason, Refusal } from './refusal.ts';
import { readSong, readSound } from './song.ts';
import { site } from './site.ts';
import { getSoundPlace, sendSound, storeSound, sweepSounds } from './sound.ts';

export { Desk } from './desk.ts';
export { Link } from './link.ts';

declare global {
	interface Env {
		/** Set by hand in Cloudflare's dashboard: "off" to take no new songs. */
		UPLOADS?: string;
	}
}

const hour = 60 * 60_000;
const ownAddresses = ['localhost', '127.0.0.1'];

/** One request, and what its address names. */
interface Asked {
	request: Request;
	env: Env;
	ctx: ExecutionContext;
	url: URL;
	id: string;
	note: string;
}

type Methods = Partial<Record<string, (asked: Asked) => Promise<Response>>>;

const id = '(?<id>[A-Za-z0-9]{16})';
const routes: [string, Methods][] = [
	['/', { GET: async () => Response.redirect(site, 302) }],
	[`/s/${id}`, { GET: getPage }],
	[`/s/${id}/song\\.m4a`, { GET: getSound }],
	[`/s/${id}/report`, { GET: getReportForm, POST: postReport }],
	['/api/v1/links', { GET: getLinks, POST: postLink }],
	[`/api/v1/links/${id}`, { GET: getLink, DELETE: deleteLink }],
	[`/api/v1/links/${id}/sound`, { PUT: putSound }],
	[`/api/v1/links/${id}/notes`, { GET: getNotes }],
	[`/api/v1/links/${id}/notes/(?<note>[A-Za-z0-9-]{8,64})`, { PUT: putNote, DELETE: deleteNote }],
];
const paths = routes.map(([path, methods]) => ({ path: new RegExp(`^${path}$`), methods }));

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		// A link's address is its key, so it travels only where nobody on the way can read it.
		if (url.protocol === 'http:' && !ownAddresses.includes(url.hostname)) {
			url.protocol = 'https:';
			return Response.redirect(url.href, 308);
		}
		try {
			for (const { path, methods } of paths) {
				const match = path.exec(url.pathname);
				if (!match) continue;
				const method = methods[request.method === 'HEAD' ? 'GET' : request.method];
				if (!method) throw new Refusal('not_allowed', `This address takes ${Object.keys(methods).join(' and ')}.`);
				const { id = '', note = '' } = match.groups ?? {};
				return await method({ request, env, ctx, url, id, note });
			}
			throw new Refusal('not_found', 'There is nothing at this address.');
		} catch (error) {
			return await refuse(error, env, url);
		}
	},

	/** Every hour: takes down the links that are due, and forgets what is over. */
	async scheduled({ scheduledTime }, env) {
		const desk = getDesk(env);
		await desk.forgetPast(scheduledTime);
		const due = await desk.getDue(scheduledTime);
		const work = due.map(async (id) => {
			// One that never came to be has only its place.
			if ((await getLinkNamed(env, id).end()) === 'not_found') await getDesk(env).release(id);
		});
		const ends = await Promise.allSettled([...work, sweepSounds(env, scheduledTime)]);
		const failed = ends.find(({ status }) => status === 'rejected');
		if (failed) throw (failed as PromiseRejectedResult).reason;
	},
} satisfies ExportedHandler<Env>;

async function refuse(error: unknown, env: Env, { pathname }: URL) {
	const refusal = error instanceof Refusal ? error : new Refusal('try_again', 'Something went wrong here.');
	// Without the address, which is a link's key.
	if (refusal !== error) console.error(error);
	const { status, reason, message } = refusal;
	const isPage = !pathname.startsWith('/api/');
	if (isPage) return status === 404 ? showPage(env, 'gone', 404) : showTrouble(env, reason, status);
	const wait = getWait(reason);
	return answerJSON({ error: reason, message }, status, wait ? { 'Retry-After': String(wait) } : undefined);
}

/** After how many seconds the same may work, if waiting helps. */
function getWait(reason: Reason) {
	if (reason === 'too_often' || reason === 'try_again') return 30;
	// A day here is one in UTC.
	return reason === 'too_much_today' ? Math.ceil((24 * hour - (Date.now() % (24 * hour))) / 1000) : undefined;
}

//==============================================================================
// What Phazite asks for.

/** Makes a link for a song, and says where its sound goes. */
async function postLink({ request, env, url }: Asked) {
	const owner = await readKey(request);
	await limit(env.MAKING, request);
	if (env.UPLOADS?.trim().toLowerCase() === 'off')
		throw new Refusal('uploads_off', 'The server takes no new songs for now.');
	const fields = await readFields(request, limits.songBytes);
	const song = readSong(fields);
	const sound = readSound(fields.sound);
	if (sound.bytes > song.seconds * limits.soundBytesPerSecond)
		throw new Refusal('too_big', 'The sound is too large for how long it is.');

	const made = Date.now();
	const link = { id: makeID(), owner, song, sound, made, ends: made + readSetting(env, 'LINK_DAYS') * 24 * hour };
	const until = made + readSetting(env, 'UPLOAD_HOURS') * hour;
	const most = readSetting(env, 'STORE_GB') * 1e9;
	const place = getSoundPlace(link.id, link.ends);
	take(await getLinkNamed(env, link.id).begin(link, place, until, getNetwork(request), most));
	const { origin } = url;
	const upload = { method: 'PUT', url: `${origin}/api/v1/links/${link.id}/sound` };
	return answerJSON({ ...describe(url, link), upload }, 201);
}

async function putSound({ request, env, ctx, url, id }: Asked) {
	const owner = await readKey(request);
	await limit(env.MAKING, request);
	const length = request.headers.get('Content-Length');
	if (length === null) throw new Refusal('no_length', 'The request does not say how long the file is.');
	const sound = take(await getLinkNamed(env, id).beginSound(owner));
	if (!sound.isHere) {
		if (Number(length) !== sound.bytes)
			throw new Refusal('not_the_sound', `The file has ${length} bytes, not the ${sound.bytes} that were announced.`);
		const work = storeSound(request, env, sound).then(async () => {
			if (await getLinkNamed(env, id).finishSound()) return;
			await env.SONGS.delete(sound.place);
			throw new Refusal('not_found', 'The link was taken down meanwhile.');
		});
		// To its end, even if whoever sends it hangs up: a file nobody knows of would stay.
		ctx.waitUntil(work.catch(() => {}));
		await work;
	}
	return answerJSON(describe(url, { id, ends: sound.ends }));
}

/** Someone's links, with how each stands, and how many there may be. Every link is asked, so it counts like making one. */
async function getLinks({ request, env, url }: Asked) {
	const owner = await readKey(request);
	await limit(env.MAKING, request);
	const work = (await getDesk(env).list(owner)).map(async (link) => {
		// One that can't answer now is there nonetheless.
		const state = await getLinkNamed(env, link.id).getState(owner).catch(() => undefined);
		// One that is over has its place until all of it is gone.
		if (typeof state === 'string') return [];
		return [{ ...link, ...describe(url, link), isReady: state?.isReady, notes: state?.notes }];
	});
	return answerJSON({ most: limits.linksPerOwner, links: (await Promise.all(work)).flat() });
}

async function getLink({ request, env, url, id }: Asked) {
	const owner = await readKey(request);
	await limit(env.READING, request);
	const { isReady, ends, notes } = take(await getLinkNamed(env, id).getState(owner));
	return answerJSON({ ...describe(url, { id, ends }), isReady, notes });
}

async function deleteLink({ request, env, id }: Asked) {
	const owner = await readKey(request);
	await limit(env.WRITING, request);
	take(await getLinkNamed(env, id).end(owner));
	return answerJSON(undefined, 204);
}

function describe({ origin }: URL, { id, ends }: { id: string; ends: number }) {
	return { id, page: `${origin}/s/${id}`, ends };
}

//==============================================================================
// What the listening page asks for, and Phazite for the notes.

async function getNotes({ request, env, id }: Asked) {
	const writer = await findKey(request);
	await limit(env.READING, request);
	// Cloudflare puts the W there once it has compressed an answer.
	const known = /^(?:W\/)?"(.+)"$/.exec(request.headers.get('If-None-Match') ?? '')?.[1];
	const { tag, notes } = take(await getLinkNamed(env, id).getNotes(writer, known));
	const headers = { ETag: `"${tag}"`, 'Cache-Control': 'private, no-cache', Vary: 'Authorization' };
	return notes ? answerJSON({ notes }, 200, headers) : answerJSON(undefined, 304, headers);
}

async function putNote({ request, env, id, note }: Asked) {
	const writer = await readKey(request);
	await limit(env.WRITING, request);
	const sent = readNote(await readFields(request, limits.noteBytes));
	return answerJSON({ note: take(await getLinkNamed(env, id).putNote(writer, note, sent)) });
}

async function deleteNote({ request, env, id, note }: Asked) {
	const who = await readKey(request);
	await limit(env.WRITING, request);
	take(await getLinkNamed(env, id).removeNote(who, note));
	return answerJSON(undefined, 204);
}

//==============================================================================
// What people see.

async function getPage({ request, env, id }: Asked) {
	await limit(env.READING, request);
	return showSong(env, id, take(await getLinkNamed(env, id).getSong()));
}

async function getSound({ request, env, id }: Asked) {
	await limit(env.READING, request);
	return sendSound(request, env, take(await getLinkNamed(env, id).getSound()));
}

async function getReportForm({ request, env, id }: Asked) {
	await limit(env.READING, request);
	const { title } = take(await getLinkNamed(env, id).getSong());
	return showReportForm(env, id, title);
}

async function postReport({ request, env, id }: Asked) {
	await limit(env.MAKING, request);
	const { title } = take(await getLinkNamed(env, id).getSong());
	const fields = new URLSearchParams(await readText(request, limits.reportBytes));
	take(await getDesk(env).report(id, title, readReport(Object.fromEntries(fields)), getNetwork(request)));
	return showPage(env, 'reported', 200);
}

//==============================================================================

/** A setting that is a number. A mistyped one stops what needs it, as it could mean no limit at all. */
function readSetting(env: Env, name: 'LINK_DAYS' | 'STORE_GB' | 'UPLOAD_HOURS') {
	const number = Number(env[name]);
	if (number > 0) return number;
	throw new Error(`The setting ${name} is "${env[name]}", which is not a number above 0.`);
}

function getDesk(env: Env): DurableObjectStub<Desk> {
	return env.DESK.getByName('desk');
}

function getLinkNamed(env: Env, id: string): DurableObjectStub<Link> {
	return env.LINKS.getByName(id);
}

/** What was asked for, or the end of it, if the answer is a reason why not. */
function take<T>(result: T | Reason) {
	if (typeof result === 'string') throw new Refusal(result as Reason, reasons[result as Reason] ?? 'It cannot be done.');
	return result as Exclude<T, string>;
}

const reasons: Partial<Record<Reason, string>> = {
	not_found: 'There is no such link, or it has ended.',
	not_yours: 'This belongs to another key.',
	too_many: 'There are as many already as there may be.',
	too_much_today: 'Too much came from this network today.',
	full: 'The server has no room for now.',
	bad_request: 'The note is after the end of the song.',
};

/** Refuses a network that asks for too much in a minute. */
async function limit(limiter: RateLimit, request: Request) {
	const { success } = await limiter.limit({ key: getNetwork(request) });
	if (!success) throw new Refusal('too_often', 'There were too many requests in the last minute.');
}
