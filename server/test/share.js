// SPDX-License-Identifier: AGPL-3.0-or-later
// Runs the server for the tests as Cloudflare does, in its own runtime, but on this computer, with a bucket and
// databases that are gone afterwards. And songs to share, and people to share them.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import {
	createTestHarness,
	experimental_readRawConfig as readConfig,
	unstable_getMiniflareWorkerOptions as getOptions,
} from 'wrangler';
import { makeOpus, makeStems } from './mp4.js';

const root = path.resolve(import.meta.dirname, '..');
const configPath = path.join(root, 'wrangler.jsonc');
let networks = 0;

/** Starts the server, with some of its settings (wrangler.jsonc) changed, or from another file. */
export async function startServer({ vars = {}, main } = {}) {
	const changed = main && { ...readConfig({ config: configPath }).rawConfig, main: path.join(root, main) };
	const server = createTestHarness({ root, workers: [changed ? { config: changed } : { configPath, vars }] });
	const { url } = await server.listen();
	after(() => server.close());
	const worker = server.getWorker();
	const env = await worker.getEnv();
	const askFor = async (kind, name) => (await worker.getDurableObjectStorage(kind, { name })).exec;
	const [askDesk, askUsage, askCrashes] = [
		await askFor('Desk', 'desk'),
		await askFor('Usage', 'usage'),
		await askFor('Crashes', 'crashes'),
	];
	const makePerson = (person) => makeSomeone(url, person);

	return {
		url,
		env,
		/** Asks for an address as if the server were on another host. */
		fetch: (address) => worker.fetch(address, { redirect: 'manual' }),
		makePerson,
		/** Ask the databases that there is one of. */
		askDesk,
		askUsage,
		askCrashes,
		/** Makes a link with its sound, or puts one more mix on one that is there. */
		async share(ask, song = makeSong(), there = undefined) {
			const link = await make(ask, song, there);
			const answers = [await send(ask, link, song.file)];
			if (song.stemsFile) answers.push(await sendStems(ask, link, song.stemsFile));
			for (const response of answers)
				if (response.status !== 200) throw new Error(`Not sent: ${response.status} ${await response.text()}`);
			return link;
		},
		/** Asks a link's own database. */
		async askLink(id, query, ...values) {
			const { exec } = await worker.getDurableObjectStorage('Link', { name: id });
			return exec(query, ...values);
		},
		/** Has a link begin anew with what its database has: it keeps the notes in memory. */
		restart: (id) => worker.evictDurableObject('Link', { name: id }),
		restartDesk: () => worker.evictDurableObject('Desk', { name: 'desk' }),
		/** The tables a link has. */
		async getTables(id) {
			const { exec } = await worker.getDurableObjectStorage('Link', { name: id });
			const rows = await exec("SELECT name FROM sqlite_master WHERE type = 'table'");
			// The runtime on this computer keeps the object's name in one of its own.
			return rows.map(({ name }) => name).filter((name) => !name.startsWith('_'));
		},
		/** The names of the files in the bucket, or of a link's alone. */
		getFiles: async (id = '') => (await env.SONGS.list()).objects.map(({ key }) => key).filter((key) => key.includes(id)),
		/** Runs what the server does every hour. */
		runHourly: (at = Date.now()) => worker.scheduled({ cron: '17 * * * *', scheduledTime: new Date(at) }),
	};
}

/** Starts the server by itself: in front of the usual one is something that keeps from it when a sender hangs up. */
export async function startAlone(main) {
	const folder = mkdtempSync(path.join(os.tmpdir(), 'phazite-share-'));
	const wrangler = path.join(root, 'node_modules/wrangler/bin/wrangler.js');
	execFileSync(process.execPath, [wrangler, 'deploy', main, '--dry-run', '--outdir', folder], { cwd: root });
	const file = `${path.parse(main).name}.js`;
	const contents = readFileSync(path.join(folder, file), 'utf8');
	rmSync(folder, { recursive: true });
	const { modulesRules, ...options } = getOptions(configPath).workerOptions;
	const changes = { name: 'alone', modules: [{ type: 'ESModule', path: file, contents }], unsafeDirectSockets: [{}] };
	// The runtime that wrangler brings along.
	const { convertV4MiniflareOptions, Miniflare } = createRequire(import.meta.resolve('wrangler'))('miniflare');
	const runtime = new Miniflare(convertV4MiniflareOptions({ ...options, ...changes }));
	after(() => runtime.dispose());
	await runtime.ready;
	const url = await runtime.unsafeGetDirectURL('alone');
	return { url, env: await runtime.getBindings(), makePerson: (person) => makeSomeone(url, person) };
}

/** Someone with a key of their own, on a network of their own, unless told otherwise. They ask for an address. */
function makeSomeone(url, { key = makeKey(), network = `203.0.113.${++networks}` } = {}) {
	return async function ask(method, address, { body, headers, ...options } = {}) {
		const own = { 'CF-Connecting-IP': network, ...(key && { Authorization: `Bearer ${key}` }) };
		const isJSON = body !== undefined && Object.getPrototypeOf(body) === Object.prototype;
		const init = { method, redirect: 'manual', headers: { ...own, ...headers }, ...options };
		return fetch(new URL(address, url), { ...init, body: isJSON ? JSON.stringify(body) : body });
	};
}

/** Makes a link, or one more mix on one that is there. Returns what the server says of it, with how to send the sound. */
export async function make(ask, song, there = undefined) {
	const response = await ask('POST', there ? `/api/v1/links/${there.id}/mixes` : '/api/v1/links', { body: song.body });
	if (response.status !== 201) throw new Error(`Not made: ${response.status} ${await response.text()}`);
	return response.json();
}

export const send = (ask, { upload }, file, options) => ask(upload.method, upload.url, { body: file, ...options });
export const sendStems = (ask, { stemsUpload }, file, options) => send(ask, { upload: stemsUpload }, file, options);

export const makeKey = () => randomBytes(32).toString('base64url');

/** What Phazite tells of a file. */
export const tellOf = (file) => ({ bytes: file.length, sha256: createHash('sha256').update(file).digest('hex') });

/** A song, as Phazite tells of it, and its sound, with that of its stems if there are names for some. */
export function makeSong({ seconds = 4, file = makeOpus({ seconds }), mix = 'Second mix', stems = [], ...changes } = {}) {
	const bars = Math.max(Math.floor(seconds / 2), 1);
	const stemsFile = stems.length > 0 ? makeStems({ seconds, count: stems.length }) : undefined;
	const tracks = stems.map((name, index) => ({ name, colour: index % 2 ? 'blue' : 'orange' }));
	const body = {
		title: 'House Groove',
		version: { name: mix, date: '2026-12-26' },
		seconds,
		bars: Array.from({ length: bars + 1 }, (_, bar) => (bar * seconds) / bars),
		sections: [{ name: 'Intro', bar: 1, colour: 'orange' }],
		waveform: Buffer.alloc(bars * 8, 100).toString('base64'),
		sound: tellOf(file),
		...(stemsFile && { stems: { tracks, sound: tellOf(stemsFile) } }),
		...changes,
	};
	return { body, file, stemsFile };
}

/** Begins to ask for something by hand, to send its body in parts, or to hang up (`resetAndDestroy()`). */
export async function beginToAsk(key, method, address, body, { bytes = body.length, headers = [] } = {}) {
	const { hostname, port, pathname } = new URL(address);
	const socket = net.connect(Number(port), hostname);
	await new Promise((go, fail) => socket.once('connect', go).once('error', fail));
	socket.on('error', () => {});
	const head = [
		`${method} ${pathname} HTTP/1.1`,
		`Host: ${hostname}:${port}`,
		`Authorization: Bearer ${key}`,
		`CF-Connecting-IP: 198.51.100.${++networks}`,
		`Content-Length: ${body.length}`,
		...headers,
	];
	socket.write(`${head.join('\r\n')}\r\n\r\n`);
	await new Promise((go) => socket.write(body.subarray(0, bytes), go));
	return socket;
}

/** Where links tell of their changes. */
export const getLiveAddress = (...links) => `/api/v1/live?links=${links.map(({ id }) => id).join(',')}`;

/** Listens to links. Says what it hears, one after the other, and nothing once the stream is over. */
export async function listen(ask, ...links) {
	const connection = new AbortController();
	const answer = await ask('GET', getLiveAddress(...links), { signal: connection.signal });
	assert.equal(answer.status, 200);
	assert.equal(answer.headers.get('Content-Type'), 'text/event-stream');
	return { hear: makeHearing(answer.body), leave: () => connection.abort() };
}

/** Says with each call what comes next in a stream of events. */
export function makeHearing(body) {
	const reader = body.pipeThrough(new TextDecoderStream()).getReader();
	let text = '';
	return async () => {
		for (;;) {
			const [event, ...rest] = text.split('\n\n');
			if (rest.length === 0) {
				const { value, done } = await reader.read();
				if (done) return undefined;
				text += value;
				continue;
			}
			text = rest.join('\n\n');
			const data = /^data: (.*)$/m.exec(event)?.[1];
			if (data) return JSON.parse(data);
		}
	};
}

/** Waits until something is so, for as long as only a fault takes. */
export async function until(isSo, what) {
	for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((go) => setTimeout(go, 50)))
		if (await isSo()) return;
	throw new Error(`It never came to be: ${what}.`);
}
