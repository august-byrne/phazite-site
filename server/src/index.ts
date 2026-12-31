// SPDX-License-Identifier: AGPL-3.0-or-later
// Phazite's server. Phazite sends a song's sound and gets a link for it, and may send more mixes to the same link; whoever
// has it hears them in a browser and leaves notes. Beside that it adds up how Phazite is used, and keeps where it stopped,
// from those who agreed to send it. README.md says what each address does.

import { answerEvents, answerJSON, answerText } from './answers.ts';
import { readFields, readText } from './check.ts';
import { type Crashes, readCrash } from './crashes.ts';
import { readUsage } from './day.ts';
import type { Desk } from './desk.ts';
import { findKey, getNetwork, makeID, readKey } from './keys.ts';
import { addUp, type Link, type NewMix, type SoundKind } from './link.ts';
import { limits } from './limits.ts';
import { tellOfChanges } from './live.ts';
import { readNote, readReply, readReport } from './note.ts';
import { checkOwner } from './owner.ts';
import { showPage, showReportForm, showSong, showTrouble, showUsage, writeSong } from './pages.ts';
import { type Reason, Refusal } from './refusal.ts';
import { readSong, readSound, readStems } from './song.ts';
import { site } from './site.ts';
import { makeSoundPlace, sendSound, storeSound, sweepSounds } from './sound.ts';
import type { Usage } from './usage.ts';

export { Crashes } from './crashes.ts';
export { Desk } from './desk.ts';
export { Link } from './link.ts';
export { Usage } from './usage.ts';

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
	mix: number;
	note: string;
	reply: string;
}

type Methods = Partial<Record<string, (asked: Asked) => Promise<Response>>>;

const id = '(?<id>[A-Za-z0-9]{16})';
const mix = '(?<mix>[1-9][0-9]{0,8})';
const note = '(?<note>[A-Za-z0-9-]{8,64})';
const reply = '(?<reply>[A-Za-z0-9-]{8,64})';
const routes: [string, Methods][] = [
	['/', { GET: async () => Response.redirect(site, 302) }],
	[`/s/${id}`, { GET: getPage }],
	[`/s/${id}/${mix}\\.m4a`, { GET: getSound }],
	[`/s/${id}/${mix}-stems\\.m4a`, { GET: getStems }],
	[`/s/${id}/report`, { GET: getReportForm, POST: postReport }],
	['/api/v1/links', { GET: getLinks, POST: postLink }],
	[`/api/v1/links/${id}`, { GET: getLink, DELETE: deleteLink }],
	[`/api/v1/links/${id}/mixes`, { POST: postMix }],
	[`/api/v1/links/${id}/mixes/${mix}`, { DELETE: deleteMix }],
	[`/api/v1/links/${id}/mixes/${mix}/sound`, { PUT: putSound }],
	[`/api/v1/links/${id}/mixes/${mix}/stems`, { PUT: putStems }],
	[`/api/v1/links/${id}/song`, { GET: getSong }],
	[`/api/v1/links/${id}/notes`, { GET: getNotes }],
	[`/api/v1/links/${id}/notes/${note}`, { PUT: putNote, DELETE: deleteNote }],
	[`/api/v1/links/${id}/notes/${note}/done`, { PUT: tickNote, DELETE: untickNote }],
	[`/api/v1/links/${id}/notes/${note}/replies/${reply}`, { PUT: putReply, DELETE: deleteReply }],
	['/api/v1/live', { GET: getLive }],
	['/usage', { GET: getUsagePage }],
	['/usage/all', { GET: getWholeUsagePage }],
	['/api/v1/usage', { GET: getUsage, POST: postUsage }],
	['/crashes', { GET: getCrashPage }],
	['/api/v1/crashes', { GET: getCrashes, POST: postCrash }],
];
const paths = routes.map(([path, methods]) => ({ path: new RegExp(`^${path}$`), methods }));
/** Links that a program names, one after the other. */
const idList = /^[A-Za-z0-9]{16}(,[A-Za-z0-9]{16})*$/;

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
				const { id = '', mix, note = '', reply = '' } = match.groups ?? {};
				return await method({ request, env, ctx, url, id, mix: Number(mix), note, reply });
			}
			throw new Refusal('not_found', 'There is nothing at this address.');
		} catch (error) {
			return await refuse(error, env, url);
		}
	},

	/** Every hour: takes down what is due, and forgets what is over. */
	async scheduled({ scheduledTime }, env) {
		const desk = getDesk(env);
		await desk.forgetPast(scheduledTime);
		const due = await desk.getDue(scheduledTime);
		const work = due.map(async ({ link, number }) => {
			const end = await getLinkNamed(env, link).end(undefined, number);
			// What never came to be has only its place.
			if (end === 'not_found') await getDesk(env).release(link, number === undefined ? undefined : [number]);
		});
		const others = [getCounts(env), getCrashDesk(env)].map((each) => each.forgetPast(scheduledTime));
		const ends = await Promise.allSettled([...work, sweepSounds(env, scheduledTime), ...others]);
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
	const wait = getWait(reason);
	const headers = {
		...(wait && !isPage && { 'Retry-After': String(wait) }),
		// The browser asks for the password then.
		...(reason === 'not_owner' && { 'WWW-Authenticate': 'Basic realm="Phazite", charset="UTF-8"' }),
	};
	if (isPage) return status === 404 ? showPage(env, 'gone', 404) : showTrouble(env, reason, status, headers);
	return answerJSON({ error: reason, message }, status, headers);
}

/** After how many seconds the same may work, if waiting helps. */
function getWait(reason: Reason) {
	if (reason === 'too_often' || reason === 'try_again') return 30;
	// A day here is one in UTC.
	return reason === 'too_much_today' ? Math.ceil((24 * hour - (Date.now() % (24 * hour))) / 1000) : undefined;
}

//==============================================================================
// What Phazite asks for.

/** Makes a link for a song, and says where its sound goes, and its stems. */
async function postLink(asked: Asked) {
	const { request, env } = asked;
	const owner = await readKey(request);
	await limit(env.MAKING, request);
	const id = makeID();
	const mix = await readMix(asked, id);
	const [network, room] = [getNetwork(request), readRoom(env)];
	take(await getDesk(env).check({ owner, bytes: addUp(mix.sounds) }, network, room));
	const number = take(await getLinkNamed(env, id).begin(id, owner, mix, network, room));
	return answerNewMix({ ...asked, id, mix: number }, mix);
}

/** Puts one more mix of its song on a link, and says where its files go. */
async function postMix(asked: Asked) {
	const { request, env, id } = asked;
	const owner = await readKey(request);
	await limit(env.MAKING, request);
	const mix = await readMix(asked, id);
	const number = take(await getLinkNamed(env, id).addMix(owner, mix, getNetwork(request), readRoom(env)));
	return answerNewMix({ ...asked, mix: number }, mix);
}

/** Reads what a request says of a mix. */
async function readMix({ request, env }: Asked, id: string): Promise<NewMix> {
	if (env.UPLOADS?.trim().toLowerCase() === 'off')
		throw new Refusal('uploads_off', 'The server takes no new songs for now.');
	const fields = await readFields(request, limits.songBytes);
	const song = readSong(fields);
	const sound = readSound(fields.sound);
	const stems = readStems(fields.stems);
	const longest = song.seconds * limits.soundBytesPerSecond;
	if (sound.bytes > longest) throw new Refusal('too_big', 'The sound is too large for how long it is.');
	if (stems && stems.sound.bytes > longest * stems.tracks.length)
		throw new Refusal('too_big', 'The stems are too large for how long they are.');
	const made = Date.now();
	const until = made + readSetting(env, 'UPLOAD_HOURS') * hour;
	const ends = made + readSetting(env, 'LINK_DAYS') * 24 * hour;
	const place = () => makeSoundPlace(id, ends);
	const sounds: NewMix['sounds'] = [{ ...sound, kind: 'sound', stems: [], place: place() }];
	if (stems) sounds.push({ ...stems.sound, kind: 'stems', stems: stems.tracks, place: place() });
	return { song, sounds, made, until, ends };
}

function answerNewMix({ url, id, mix }: Asked, { sounds, ends }: NewMix) {
	const tell = (kind: SoundKind) => ({ method: 'PUT', url: `${url.origin}/api/v1/links/${id}/mixes/${mix}/${kind}` });
	const hasStems = sounds.some(({ kind }) => kind === 'stems');
	const uploads = { upload: tell('sound'), ...(hasStems && { stemsUpload: tell('stems') }) };
	return answerJSON({ ...describe(url, { id, ends }), mix, ...uploads }, 201);
}

async function putSound(asked: Asked) {
	return takeSound(asked, 'sound');
}

async function putStems(asked: Asked) {
	return takeSound(asked, 'stems');
}

/** Takes one of the files that were announced for a mix. */
async function takeSound({ request, env, ctx, url, id, mix }: Asked, kind: SoundKind) {
	const owner = await readKey(request);
	await limit(env.MAKING, request);
	const length = request.headers.get('Content-Length');
	if (length === null) throw new Refusal('no_length', 'The request does not say how long the file is.');
	const sound = take(await getLinkNamed(env, id).beginSound(owner, mix, kind));
	if (!sound.isHere) {
		if (Number(length) !== sound.bytes)
			throw new Refusal('not_the_sound', `The file has ${length} bytes, not the ${sound.bytes} that were announced.`);
		const work = storeSound(request, env, sound).then(async () => {
			if (await getLinkNamed(env, id).finishSound(mix, kind)) return;
			await env.SONGS.delete(sound.place);
			throw new Refusal('not_found', 'It was taken down meanwhile.');
		});
		// To its end, even if whoever sends it hangs up: a file nobody knows of would stay.
		ctx.waitUntil(work.catch(() => {}));
		await work;
	}
	return answerJSON({ ...describe(url, { id, ends: sound.ends }), mix });
}

/** Someone's links, with how each stands, and how many there may be, of links and of mixes on one. Every link is asked,
so it counts like making one. */
async function getLinks({ request, env, url }: Asked) {
	const owner = await readKey(request);
	await limit(env.MAKING, request);
	const booked = Map.groupBy(await getDesk(env).list(owner), ({ link }) => link);
	const work = [...booked].map(async ([id, mixes]) => {
		// One that can't answer now is there nonetheless, as far as the desk knows it.
		const known = {
			ends: Math.max(...mixes.map(({ ends }) => ends)),
			mixes: mixes.map(({ link, owner, ...mix }) => mix),
		};
		const state = await getLinkNamed(env, id).getState(owner).catch(() => known);
		// One that is over has its place until all of it is gone.
		return typeof state === 'string' ? [] : [describeLink(url, id, state)];
	});
	const { linksPerOwner: most, mixesPerLink: mostMixes } = limits;
	return answerJSON({ most, mostMixes, links: (await Promise.all(work)).flat() });
}

async function getLink({ request, env, url, id }: Asked) {
	const owner = await readKey(request);
	await limit(env.READING, request);
	return answerJSON(describeLink(url, id, take(await getLinkNamed(env, id).getState(owner))));
}

async function deleteLink({ request, env, id }: Asked) {
	const owner = await readKey(request);
	await limit(env.WRITING, request);
	take(await getLinkNamed(env, id).end(owner));
	return answerJSON(undefined, 204);
}

async function deleteMix({ request, env, id, mix }: Asked) {
	const owner = await readKey(request);
	await limit(env.WRITING, request);
	take(await getLinkNamed(env, id).end(owner, mix));
	return answerJSON(undefined, 204);
}

function describeLink<State extends { ends: number }>(url: URL, id: string, { ends, ...state }: State) {
	return { ...describe(url, { id, ends }), ...state };
}

function describe({ origin }: URL, { id, ends }: { id: string; ends: number }) {
	return { id, page: `${origin}/s/${id}`, ends };
}

//==============================================================================
// What the listening page asks for, and Phazite for the notes.

/** The song with all of its mixes, as it is in the page: for a page that is open as a new mix comes. */
async function getSong({ request, env, id }: Asked) {
	await limit(env.READING, request);
	return answerText(writeSong(id, take(await getLinkNamed(env, id).getSong())));
}

async function getNotes({ request, env, id }: Asked) {
	const reader = await findKey(request);
	await limit(env.READING, request);
	// Cloudflare puts the W there once it has compressed an answer.
	const known = /^(?:W\/)?"(.+)"$/.exec(request.headers.get('If-None-Match') ?? '')?.[1];
	const { tag, ...news } = take(await getLinkNamed(env, id).getNotes(reader, known));
	const headers = { ETag: `"${tag}"`, 'Cache-Control': 'private, no-cache', Vary: 'Authorization' };
	return 'notes' in news ? answerJSON(news, 200, headers) : answerJSON(undefined, 304, headers);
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

async function tickNote(asked: Asked) {
	return setDone(asked, true);
}

async function untickNote(asked: Asked) {
	return setDone(asked, false);
}

/** Ticks a note off, or takes its tick away, for the link's owner. */
async function setDone({ request, env, id, note }: Asked, isDone: boolean) {
	const owner = await readKey(request);
	await limit(env.WRITING, request);
	return answerJSON({ note: take(await getLinkNamed(env, id).tickNote(owner, note, isDone)) });
}

async function putReply({ request, env, id, note, reply }: Asked) {
	const writer = await readKey(request);
	await limit(env.WRITING, request);
	const sent = readReply(await readFields(request, limits.noteBytes));
	return answerJSON({ note: take(await getLinkNamed(env, id).putReply(writer, note, reply, sent)) });
}

async function deleteReply({ request, env, id, note, reply }: Asked) {
	const who = await readKey(request);
	await limit(env.WRITING, request);
	take(await getLinkNamed(env, id).removeReply(who, note, reply));
	return answerJSON(undefined, 204);
}

/** Tells of each change of these links' notes and mixes, as it comes. */
async function getLive({ request, env, url }: Asked) {
	await limit(env.READING, request);
	const named = url.searchParams.get('links') ?? '';
	const ids = [...new Set(named.split(','))];
	if (!idList.test(named) || ids.length > limits.linksPerListener)
		throw new Refusal('bad_request', `The address needs "?links=" with up to ${limits.linksPerListener} links' IDs.`);
	const time = readSetting(env, 'LIVE_MINUTES') * 60_000;
	// Who asks only how it would be answered isn't listening.
	const isListening = request.method !== 'HEAD';
	return answerEvents(isListening ? await tellOfChanges(env.LINKS, ids, { time, gone: request.signal }) : null);
}

//==============================================================================
// What people see.

async function getPage({ request, env, id }: Asked) {
	await limit(env.READING, request);
	return showSong(env, id, take(await getLinkNamed(env, id).getSong()));
}

async function getSound({ request, env, id, mix }: Asked) {
	await limit(env.READING, request);
	return sendSound(request, env, take(await getLinkNamed(env, id).getSound(mix, 'sound')));
}

/** The stems of the newest mix, all in one file. */
async function getStems({ request, env, id, mix }: Asked) {
	await limit(env.READING, request);
	return sendSound(request, env, take(await getLinkNamed(env, id).getSound(mix, 'stems')));
}

async function getReportForm({ request, env, id }: Asked) {
	await limit(env.READING, request);
	const { title } = take(await getLinkNamed(env, id).getSong());
	return showReportForm(env, id, title);
}

async function postReport({ request, env, id }: Asked) {
	await limit(env.MAKING, request);
	// Not one that another site's page has its visitors' browsers send.
	if ((request.headers.get('Sec-Fetch-Site') ?? 'same-origin') !== 'same-origin')
		throw new Refusal('not_yours', 'Another site sent this.');
	const { title } = take(await getLinkNamed(env, id).getSong());
	const fields = new URLSearchParams(await readText(request, limits.reportBytes));
	take(await getDesk(env).report(id, title, readReport(Object.fromEntries(fields)), getNetwork(request)));
	return showPage(env, 'reported', 200);
}

//==============================================================================
// How Phazite is used and where it stopped, from those who agreed to send it. Nothing of that has a key.

async function postUsage({ request, env }: Asked) {
	await limit(env.MAKING, request);
	refuseBrowsers(request);
	const record = readUsage(await readFields(request, limits.usageBytes), Date.now());
	take(await getCounts(env).add(record, getNetwork(request)));
	return answerJSON(undefined, 204);
}

async function getUsage({ request, env }: Asked) {
	await limit(env.READING, request);
	return answerText(await getCounts(env).summarize());
}

async function getUsagePage({ request, env }: Asked) {
	await limit(env.READING, request);
	return showUsage(env, await getCounts(env).summarize());
}

/** The same page with all that has come so far, for whoever runs the server: with few users, everyone else waits long. */
async function getWholeUsagePage({ request, env }: Asked) {
	await letOwnerIn(request, env);
	const when = 'This is all that has come so far, for whoever runs the server. Everyone else sees it after a day on which at least ten networks sent some.';
	return showUsage(env, await getCounts(env).summarizeAll(Date.now()), when);
}

async function postCrash({ request, env }: Asked) {
	await limit(env.MAKING, request);
	refuseBrowsers(request);
	const crash = readCrash(await readText(request, limits.crashBytes));
	take(await getCrashDesk(env).add(crash, getNetwork(request)));
	return answerJSON(undefined, 204);
}

/** Refuses what a page sent. Any site could have its visitors' browsers send something here, each from a network of its
own. A browser says where a request comes from, and Phazite is none. */
function refuseBrowsers({ headers }: Request) {
	if (headers.has('Origin') || headers.has('Sec-Fetch-Site')) throw new Refusal('not_yours', 'Only Phazite sends this.');
}

/** The crash reports, for whoever runs the server. */
async function getCrashes({ request, env }: Asked) {
	await letOwnerIn(request, env);
	return answerText(await getCrashDesk(env).list());
}

/** The page that shows them, which asks for them by itself. */
async function getCrashPage({ request, env }: Asked) {
	await letOwnerIn(request, env);
	return showPage(env, 'crashes', 200);
}

async function letOwnerIn(request: Request, env: Env) {
	// First: after too many tries the right password opens nothing either, so that nobody finds it by trying on.
	await limit(env.MAKING, request);
	await checkOwner(request, env);
}

//==============================================================================

/** A setting that is a number. A mistyped one stops what needs it, as it could mean no limit at all. */
function readSetting(env: Env, name: 'LINK_DAYS' | 'LIVE_MINUTES' | 'STORE_GB' | 'UPLOAD_HOURS') {
	const number = Number(env[name]);
	if (number > 0) return number;
	throw new Error(`The setting ${name} is "${env[name]}", which is not a number above 0.`);
}

/** How much all songs together may take, in bytes. */
function readRoom(env: Env) {
	return readSetting(env, 'STORE_GB') * 1e9;
}

function getDesk(env: Env): DurableObjectStub<Desk> {
	return env.DESK.getByName('desk');
}

function getLinkNamed(env: Env, id: string): DurableObjectStub<Link> {
	return env.LINKS.getByName(id);
}

function getCounts(env: Env): DurableObjectStub<Usage> {
	return env.USAGE.getByName('usage');
}

function getCrashDesk(env: Env): DurableObjectStub<Crashes> {
	return env.CRASHES.getByName('crashes');
}

/** What was asked for, or the end of it, if the answer is a reason why not. */
function take<T>(result: T | Reason) {
	if (typeof result === 'string') throw new Refusal(result as Reason, reasons[result as Reason] ?? 'It cannot be done.');
	return result as Exclude<T, string>;
}

const reasons: Partial<Record<Reason, string>> = {
	not_found: 'It is not there, or it has ended.',
	not_yours: 'This belongs to another key.',
	note_gone: 'The note is not there anymore.',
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
