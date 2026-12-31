// SPDX-License-Identifier: AGPL-3.0-or-later
// Whoever listens to a link hears of each change of what its listeners get, moments after it.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { getLiveAddress, listen, make, makeHearing, makeSong, send, startAlone, startServer, until } from './share.js';

const server = await startServer();
const { makePerson, restart, share } = server;
const owner = makePerson();
const none = 'A'.repeat(16);

const put = (ask, link, id, text) =>
	ask('PUT', `/api/v1/links/${link.id}/notes/${id}`, { body: { at: 1, text, name: '' } });
/** The number that the notes' tag begins with. */
const getChanges = async (ask, link) =>
	Number.parseInt((await ask('GET', `/api/v1/links/${link.id}/notes`)).headers.get('ETag').slice(1), 10);

/** Has something change, and checks that whoever listens hears of it, and what they hear. */
async function hearOf(listening, ask, link, change) {
	const before = await getChanges(ask, link);
	await change();
	const heard = await listening.hear();
	assert.deepEqual(heard, { id: link.id, changes: before + 1 });
	assert.equal(await getChanges(ask, link), heard.changes);
}

test('whoever listens to a link hears of each change, and of how it is at first', async () => {
	const link = await share(owner);
	const ann = makePerson();
	const note = randomUUID();
	await put(ann, link, note, 'One');
	// Without a key, as a browser asks for events.
	const listening = await listen(makePerson({ key: null }), link);
	assert.deepEqual(await listening.hear(), { id: link.id, changes: await getChanges(ann, link) });
	const address = `/api/v1/links/${link.id}/notes/${note}`;
	const song = makeSong();
	const more = await make(owner, song, link);
	for (const change of [
		() => put(ann, link, note, 'Two'),
		() => put(ann, link, randomUUID(), 'Another'),
		() => owner('PUT', `${address}/done`),
		() => owner('DELETE', `${address}/done`),
		() => owner('PUT', `${address}/replies/12345678`, { body: { text: 'Yes', name: '' } }),
		() => owner('DELETE', `${address}/replies/12345678`),
		() => ann('DELETE', address),
		() => send(owner, more, song.file),
		() => owner('DELETE', `/api/v1/links/${link.id}/mixes/1`),
	])
		await hearOf(listening, ann, link, change);
	listening.leave();
});

test('whoever listens to several links hears which one it is, and of which it hears nothing', async () => {
	const links = [await share(owner), await share(owner)];
	const ann = makePerson();
	const listening = await listen(ann, links[0], { id: none }, links[1]);
	const first = [await listening.hear(), await listening.hear(), await listening.hear()];
	const [one, , two] = first;
	// One that isn't there has no number.
	assert.deepEqual(first, [
		{ id: links[0].id, changes: one.changes },
		{ id: none },
		{ id: links[1].id, changes: two.changes },
	]);
	for (const link of [links[1], links[0]])
		await hearOf(listening, ann, link, () => put(ann, link, randomUUID(), 'One'));
	listening.leave();
	assert.deepEqual(await server.getTables(none), []);
});

test('a link that slept meanwhile tells whoever listens nonetheless', async () => {
	const link = await share(owner);
	const ann = makePerson();
	const listening = await listen(ann, link);
	await listening.hear();
	for (let time = 0; time < 2; ++time) {
		await restart(link.id);
		await hearOf(listening, ann, link, () => put(ann, link, randomUUID(), 'One'));
	}
	listening.leave();
});

test('whoever listens hears that a link ends, and asks what became of it', async () => {
	const [link, other] = [await share(owner), await share(owner)];
	const ann = makePerson();
	const listening = await listen(ann, link, other);
	const { changes } = await listening.hear();
	await listening.hear();
	await owner('DELETE', `/api/v1/links/${link.id}`);
	assert.deepEqual(await listening.hear(), { id: link.id, changes: changes + 1 });
	assert.equal((await ann('GET', `/api/v1/links/${link.id}/notes`)).status, 404);
	// It goes on for the other.
	await hearOf(listening, ann, other, () => put(ann, other, randomUUID(), 'One'));
	listening.leave();
	const then = await listen(ann, link);
	assert.deepEqual(await then.hear(), { id: link.id });
	then.leave();
});

test('whoever listens hears again and again how it is, and has to ask anew after a while', async () => {
	const short = await startServer({ vars: { LIVE_MINUTES: String(27 / 60) } });
	const link = await short.share(short.makePerson());
	const listening = await listen(short.makePerson(), link, { id: none });
	const begun = Date.now();
	const first = await listening.hear();
	assert.deepEqual(await listening.hear(), { id: none });
	// Programs take a stream for dead that has said nothing for a minute.
	assert.deepEqual(await listening.hear(), first);
	const silence = Date.now() - begun;
	assert.ok(silence > 20_000 && silence < 40_000, `It said nothing for ${silence} ms.`);
	assert.deepEqual(await listening.hear(), { id: none });
	assert.equal(await listening.hear(), undefined);
});

test('only so many links are listened to at once, and only links', async () => {
	const ann = makePerson();
	const ask = async (query) => {
		const answer = await ann('GET', `/api/v1/live${query}`);
		return [answer.status, (await answer.json()).error];
	};
	const eleven = Array.from({ length: 11 }, (_, number) => String(number).padStart(16, 'A')).join(',');
	for (const query of ['', '?links=', '?links=x', `?links=${none},`, `?links=${none},../../x`, `?links=${eleven}`])
		assert.deepEqual(await ask(query), [400, 'bad_request'], query);
	// Asked for twice, it is told of once.
	const listening = await listen(ann, { id: none }, { id: none }, { id: 'B'.repeat(16) });
	assert.deepEqual([await listening.hear(), await listening.hear()], [{ id: none }, { id: 'B'.repeat(16) }]);
	listening.leave();
});

//==============================================================================
// On a Cloudflare that fails, and without what a test has in front of the server.

const alone = await startAlone('test/broken.js');

/** A link there, with how many listen to it, and what can be done to it. */
async function shareAlone(ask) {
	const song = makeSong();
	const link = await make(ask, song);
	await send(ask, link, song.file);
	const getStub = () => alone.env.LINKS.getByName(link.id);
	return { ...link, getStub, has: (count) => until(async () => (await getStub().countSockets()) === count, `${count} listen`) };
}

test('a link tells so many at once, and says so to the next', async () => {
	const own = alone.makePerson();
	const link = await shareAlone(own);
	/** Listens over a connection that can break off, as a network's does. */
	const listen = async () => {
		const headers = { 'CF-Connecting-IP': '198.51.100.1' };
		const answer = await new Promise((go, fail) =>
			http.get(new URL(getLiveAddress(link), alone.url), { headers, agent: false }, go).once('error', fail)
		);
		answer.on('error', () => {});
		return { heard: await makeHearing(Readable.toWeb(answer))(), breakOff: () => answer.socket.resetAndDestroy() };
	};
	// As many as there may be, but for one.
	await link.getStub().openSockets(199);
	const last = await listen();
	assert.equal(typeof last.heard.changes, 'number');
	const late = await listen();
	assert.deepEqual(late.heard, { id: link.id });
	await link.has(200);
	// Who goes makes room.
	last.breakOff();
	await link.has(199);
	const next = await listen();
	assert.equal(typeof next.heard.changes, 'number');
	next.breakOff();
	late.breakOff();
	await link.has(199);
	// Nor does anyone listen who asks only how they would be answered.
	assert.equal((await own('HEAD', getLiveAddress(link))).status, 200);
	await link.has(199);
});

test('a link that fails to say how it is keeps nobody from hearing of the others', async () => {
	const own = alone.makePerson();
	const [link, other] = [await shareAlone(own), await shareAlone(own)];
	await other.getStub().failToTell();
	const listening = await listen(own, other, link);
	assert.deepEqual(await listening.hear(), { id: other.id });
	assert.deepEqual(await listening.hear(), { id: link.id, changes: await getChanges(own, link) });
	await hearOf(listening, own, link, () => put(own, link, randomUUID(), 'One'));
	listening.leave();
	// Whoever listens to that one alone is told to ask again.
	const answer = await own('GET', getLiveAddress(other));
	assert.deepEqual([answer.status, (await answer.json()).error], [503, 'try_again']);
});

test('the stream ends as a link breaks down that is listened to, so that whoever listens asks anew', async () => {
	const own = alone.makePerson();
	const [link, other] = [await shareAlone(own), await shareAlone(own)];
	const listening = await listen(own, link, other);
	await listening.hear();
	await listening.hear();
	await Promise.all([link.has(1), other.has(1)]);
	await assert.rejects(link.getStub().breakDown());
	assert.equal(await listening.hear(), undefined);
	await Promise.all([link.has(0), other.has(0)]);
	const again = await listen(own, link, other);
	await again.hear();
	await again.hear();
	await hearOf(again, own, link, () => put(own, link, randomUUID(), 'One'));
	again.leave();
});
