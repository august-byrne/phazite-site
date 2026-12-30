// SPDX-License-Identifier: AGPL-3.0-or-later
// What a link's listeners get: its page, with nothing in it that its song's maker could make run there, the sound in the
// parts a player asks for, and a form to report it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { make, makeSong, startServer } from './share.js';

const server = await startServer();
const { askDesk, makePerson, share } = server;
const ask = makePerson();
const listener = makePerson({ key: null });

const decode = (text) =>
	text.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
const find = (html, pattern) => decode(pattern.exec(html)?.[1] ?? 'nothing found');
const getData = (html) => JSON.parse(/<script[^>]* id="data"[^>]*>(.*?)<\/script>/s.exec(html)[1]);

test('the page has the song', async () => {
	const song = makeSong();
	const link = await share(ask, song);
	const answer = await listener('GET', `/s/${link.id}`);
	const html = await answer.text();
	assert.equal(answer.headers.get('Content-Type'), 'text/html; charset=utf-8');
	assert.equal(find(html, /<title[^>]*>(.*?)<\/title>/), 'House Groove | Phazite');
	assert.equal(find(html, /<h1 [^>]*>(.*?)<\/h1>/), 'House Groove');
	assert.equal(find(html, /<p class="version"[^>]*>(.*?)<\/p>/), 'Second mix · Dec 26, 2026');
	assert.equal(find(html, /<meta property="og:title" content="(.*?)"/), 'House Groove');
	assert.equal(find(html, /<meta property="og:description" content="(.*?)"/), 'Hear House Groove and leave notes.');
	assert.equal(find(html, /<audio [^>]*src="(.*?)"/), `/s/${link.id}/1.m4a`);
	assert.equal(find(html, /<a id="report" href="(.*?)"/), `/s/${link.id}/report`);
	const ends = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(link.ends);
	assert.equal(find(html, /<span id="ends"[^>]*>(.*?)<\/span>/), ends);
	const { sound, title, ...told } = song.body;
	const address = `/api/v1/links/${link.id}`;
	const mix = { number: 1, sound: `/s/${link.id}/1.m4a`, ...told };
	assert.deepEqual(getData(html), { id: link.id, address, ends: link.ends, title, mixes: [mix] });
	assert.doesNotMatch(html, /<main class/);
	assert.deepEqual(await (await listener('GET', `${address}/song`)).json(), getData(html));
});

test('the page has every mix that is heard, and begins with the newest', async () => {
	const ask = makePerson();
	const link = await share(ask, makeSong({ mix: 'First mix' }));
	const changes = { title: 'House Groove II', version: { name: 'Second mix', date: '2026-12-30' } };
	const { ends } = await share(ask, makeSong({ seconds: 6, ...changes }), link);
	await make(ask, makeSong({ mix: 'On its way' }), link);
	const html = await (await listener('GET', `/s/${link.id}`)).text();
	assert.equal(find(html, /<h1 [^>]*>(.*?)<\/h1>/), 'House Groove II');
	assert.equal(find(html, /<p class="version"[^>]*>(.*?)<\/p>/), 'Second mix · Dec 30, 2026');
	// The page leaves room for the switch between them, which its scripts make.
	assert.match(html, /<main class="several">/);
	assert.equal(find(html, /<audio [^>]*src="(.*?)"/), `/s/${link.id}/2.m4a`);
	const day = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(ends);
	assert.equal(find(html, /<span id="ends"[^>]*>(.*?)<\/span>/), day);
	const mixes = getData(html).mixes.map(({ number, sound, version, seconds }) => [number, sound, version.name, seconds]);
	assert.deepEqual(mixes, [
		[2, `/s/${link.id}/2.m4a`, 'Second mix', 6],
		[1, `/s/${link.id}/1.m4a`, 'First mix', 4],
	]);
	const form = await (await listener('GET', `/s/${link.id}/report`)).text();
	assert.equal(find(form, /<strong id="song"[^>]*>(.*?)<\/strong>/), 'House Groove II');
});

test('no name in a song gets out of its place on the page', async () => {
	const nasty = `"'></title></script><script>alert(1)</script><!--<script>&amp;`;
	const changes = { title: nasty, version: { name: nasty, date: '2026-12-26' } };
	const song = makeSong({ ...changes, sections: [{ name: nasty, bar: 1, colour: 'orange' }] });
	const link = await share(ask, song);
	const html = await (await listener('GET', `/s/${link.id}`)).text();
	assert.equal(find(html, /<title[^>]*>(.*?)<\/title>/), `${nasty} | Phazite`);
	assert.equal(find(html, /<h1 [^>]*>(.*?)<\/h1>/), nasty);
	assert.equal(find(html, /<meta property="og:title" content="([^"]*)"/), nasty);
	const { title, mixes } = getData(html);
	assert.deepEqual([title, mixes[0].version.name, mixes[0].sections[0].name], [nasty, nasty, nasty]);
	// What is in quotes in a tag is no tag.
	const countScripts = (text) => (text.replaceAll(/="[^"]*"/g, '').match(/<\/?script|<!--/g) ?? []).length;
	const plain = await share(ask);
	assert.equal(countScripts(html), countScripts(await (await listener('GET', `/s/${plain.id}`)).text()));
	const form = await (await listener('GET', `/s/${link.id}/report`)).text();
	assert.equal(find(form, /<strong id="song"[^>]*>(.*?)<\/strong>/), nasty);
	assert.equal(countScripts(form), 0);
});

test('only the page’s own scripts and styles run, under a number made for each time it is sent', async () => {
	const link = await share(ask);
	const nonces = new Set();
	for (let time = 0; time < 2; ++time) {
		const answer = await listener('GET', `/s/${link.id}`);
		const policy = answer.headers.get('Content-Security-Policy');
		const nonce = /script-src 'self' 'nonce-([^']{24})'/.exec(policy)?.[1];
		assert.ok(nonce, policy);
		assert.ok(policy.includes(`style-src 'self' 'nonce-${nonce}'`));
		assert.ok(!policy.includes('unsafe'));
		for (const [tag] of (await answer.text()).matchAll(/<script[^>]*>/g)) assert.ok(tag.includes(`nonce="${nonce}"`), tag);
		nonces.add(nonce);
	}
	assert.equal(nonces.size, 2);
});

test('every answer says that it is nobody’s to keep, frame or guess at, and sets no cookie', async () => {
	const link = await share(ask);
	for (const [method, address, body] of [
		['GET', '/'],
		['GET', `/s/${link.id}`],
		['GET', `/s/${link.id}/1.m4a`],
		['GET', `/s/${link.id}/report`],
		['POST', `/s/${link.id}/report`, new URLSearchParams({ text: '' })],
		['GET', '/s/AAAAAAAAAAAAAAAA'],
		['GET', '/nowhere'],
		['GET', '/api/v1/links'],
		['GET', `/api/v1/links/${link.id}/notes`],
		['GET', `/api/v1/links/${link.id}/song`],
		['POST', '/api/v1/links', 'no song'],
	]) {
		const { headers, status } = await ask(method, address, { body });
		assert.equal(headers.get('Set-Cookie'), null);
		// Cloudflare's own way to send someone elsewhere.
		if (status === 302) continue;
		const what = `${method} ${address}`;
		assert.equal(headers.get('X-Content-Type-Options'), 'nosniff', what);
		assert.equal(headers.get('X-Robots-Tag'), 'noindex, nofollow', what);
		assert.equal(headers.get('Referrer-Policy'), 'no-referrer', what);
		assert.equal(headers.get('X-Frame-Options'), 'DENY', what);
		assert.match(headers.get('Content-Security-Policy'), /default-src 'none'.*frame-ancestors 'none'/, what);
		assert.match(headers.get('Cache-Control'), /^(no-store|private, .*)$/, what);
		assert.match(headers.get('Strict-Transport-Security'), /^max-age=/, what);
	}
});

test('people see a page where something is missing, programs a reason', async () => {
	const gone = await listener('GET', '/s/AAAAAAAAAAAAAAAA');
	assert.equal(gone.status, 404);
	assert.match(await gone.text(), /There’s no song here/);
	const other = await listener('GET', '/a/gone.js');
	assert.equal(other.status, 404);
	const api = await listener('GET', '/api/v1/links/AAAAAAAAAAAAAAAA/notes');
	assert.equal(api.headers.get('Content-Type'), 'application/json; charset=utf-8');
	assert.equal((await api.json()).error, 'not_found');
	const wrong = await listener('POST', '/s/AAAAAAAAAAAAAAAA');
	assert.equal(wrong.status, 405);
	assert.match(await wrong.text(), /That didn’t work/);
});

test('the server’s own address leads to Phazite, and nothing travels unencrypted', async () => {
	const home = await listener('GET', '/');
	assert.equal(home.status, 302);
	assert.equal(home.headers.get('Location'), 'https://august-byrne.github.io/phazite-site/');
	const plain = await server.fetch('http://share.example/s/AAAAAAAAAAAAAAAA?x=1');
	assert.equal(plain.status, 308);
	assert.equal(plain.headers.get('Location'), 'https://share.example/s/AAAAAAAAAAAAAAAA?x=1');
	assert.equal((await server.fetch('https://share.example/s/AAAAAAAAAAAAAAAA')).status, 404);
});

test('what the page is drawn with is there, and kept for good', async () => {
	const link = await share(ask);
	const html = await (await listener('GET', `/s/${link.id}`)).text();
	const files = [...html.matchAll(/(?:href|src)="(\/a\/[^"]+)"/g)].map(([, file]) => file);
	assert.ok(files.some((file) => file.endsWith('.js')) && files.some((file) => file.endsWith('.css')));
	for (const file of files) {
		const answer = await listener('GET', file);
		assert.equal(answer.status, 200, file);
		assert.equal(answer.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
		assert.equal(answer.headers.get('X-Content-Type-Options'), 'nosniff');
	}
});

//======================================================================================================================
// The sound.

test('a player gets the parts of the sound that it asks for', async () => {
	const song = makeSong({ seconds: 20 });
	const { file } = song;
	const link = await share(ask, song);
	const get = async (headers = {}, method = 'GET') => {
		const answer = await listener(method, `/s/${link.id}/1.m4a`, { headers });
		return { answer, status: answer.status, body: Buffer.from(await answer.arrayBuffer()), headers: answer.headers };
	};
	const whole = await get();
	assert.equal(whole.status, 200);
	assert.equal(whole.headers.get('Content-Type'), 'audio/mp4');
	assert.equal(whole.headers.get('Accept-Ranges'), 'bytes');
	assert.equal(whole.headers.get('Content-Length'), String(file.length));
	assert.ok(whole.body.equals(file));

	const last = file.length - 1;
	for (const [range, start, end] of [
		['bytes=0-1', 0, 1],
		['bytes=100-1099', 100, 1099],
		['bytes=5000-', 5000, last],
		['bytes=-500', file.length - 500, last],
		[`bytes=${last}-${last + 1000}`, last, last],
	]) {
		const part = await get({ Range: range });
		assert.equal(part.status, 206, range);
		assert.equal(part.headers.get('Content-Range'), `bytes ${start}-${end}/${file.length}`);
		assert.equal(part.headers.get('Content-Length'), String(end - start + 1));
		assert.ok(part.body.equals(file.subarray(start, end + 1)), range);
	}
	const past = await get({ Range: `bytes=${file.length}-` });
	assert.equal(past.status, 416);
	assert.equal(past.headers.get('Content-Range'), `bytes */${file.length}`);
	for (const range of ['bytes=0-1,5-6', 'bytes=9-3', 'pages=1-2'])
		assert.equal((await get({ Range: range })).status, 200, range);

	const tag = whole.headers.get('ETag');
	assert.equal((await get({ 'If-None-Match': tag })).status, 304);
	assert.equal((await get({ Range: 'bytes=0-9', 'If-Range': tag })).status, 206);
	assert.equal((await get({ Range: 'bytes=0-9', 'If-Range': '"another"' })).status, 200);
	const head = await get({ Range: 'bytes=0-9' }, 'HEAD');
	assert.equal(head.status, 200);
	assert.equal(head.headers.get('Content-Length'), String(file.length));
	assert.equal(head.body.length, 0);
});

//======================================================================================================================
// Reports.

test('a report is written down with the song it is about', async () => {
	const link = await share(ask);
	const form = await (await listener('GET', `/s/${link.id}/report`)).text();
	assert.equal(find(form, /<form [^>]*action="(.*?)"/), `/s/${link.id}/report`);
	assert.equal(find(form, /<a id="back" href="(.*?)"/), `/s/${link.id}`);
	const report = (fields) => listener('POST', `/s/${link.id}/report`, { body: new URLSearchParams(fields) });
	const sent = await report({ reason: 'rights', text: 'It is mine.\r\nAll of it.', from: 'Ann' });
	assert.equal(sent.status, 200);
	assert.match(await sent.text(), /Your report has been sent/);
	const [row] = await askDesk('SELECT * FROM reports WHERE link = ?', link.id);
	const { number, made, ...rest } = row;
	assert.ok(Date.now() - made < 60_000);
	const { title } = makeSong().body;
	const written = { reason: 'rights', text: 'It is mine.\nAll of it.', sender: 'Ann' };
	assert.deepEqual(rest, { link: link.id, title, ...written, remove: 0 });

	for (const text of ['', '   ']) assert.equal((await report({ text })).status, 400);
	for (const length of [4001, 40_000]) assert.equal((await report({ text: 'x'.repeat(length) })).status, 413);
	const waiting = await make(ask, makeSong());
	// Another site's page can't have its visitors report a song.
	const send = (site) =>
		listener('POST', `/s/${link.id}/report`, { body: new URLSearchParams({ text: 'No' }), headers: { 'Sec-Fetch-Site': site } });
	for (const site of ['cross-site', 'same-site']) assert.equal((await send(site)).status, 403);
	const early = await listener('POST', `/s/${waiting.id}/report`, { body: new URLSearchParams({ text: 'No' }) });
	assert.equal(early.status, 404);
	assert.equal((await askDesk('SELECT * FROM reports')).length, 1);
});
