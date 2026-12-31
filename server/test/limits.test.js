// SPDX-License-Identifier: AGPL-3.0-or-later
// How much the server takes, from one and from all, and that nothing stays longer than it should.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { make, makeSong, startServer, until } from './share.js';

const hour = 60 * 60_000;
const day = 24 * hour;
const getReason = async (response) => (await response.json()).error;

const server = await startServer();
const { askDesk, askLink, env, getFiles, getTables, makePerson, runHourly, share } = server;

/** Tries to make a link, for the reason why not. */
async function tryToMake(ask, song = makeSong()) {
	const response = await ask('POST', '/api/v1/links', { body: song.body });
	return response.status === 201 ? 'made' : `${response.status} ${await getReason(response)}`;
}

/** Books links by hand, as if there were these, each with one mix. */
const book = (count, { owner = 'someone', bytes = 1000, ends = Date.now() + day }) =>
	askDesk(
		`INSERT INTO mixes SELECT ?1 || value, 1, ?1, '', '', ?2, 0, ?3 FROM (
			WITH RECURSIVE numbers (value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < ?4)
			SELECT value FROM numbers
		)`,
		...[owner, bytes, ends, count]
	);
const unbook = (owner = 'someone') => askDesk('DELETE FROM mixes WHERE owner = ?', owner);

test('one key has 25 links at a time, however large they are', async () => {
	const ask = makePerson();
	const link = await share(ask);
	const [{ owner }] = await askDesk('SELECT owner FROM mixes WHERE link = ?', link.id);
	// With a second mix it is one link still.
	await share(ask, makeSong(), link);
	await book(23, { owner, bytes: 95_000_000 });
	assert.equal(await tryToMake(ask), 'made');
	assert.equal(await tryToMake(ask), '409 too_many');
	assert.equal(await tryToMake(makePerson()), 'made');
	await ask('DELETE', `/api/v1/links/${link.id}`);
	assert.equal(await tryToMake(ask), 'made');
	assert.equal(await tryToMake(ask), '409 too_many');
	await unbook(owner);
});

test('one network sends so much in a day, whatever keys it uses, and nobody can read which it was', async () => {
	const network = '192.0.2.77';
	const before = new Set((await askDesk('SELECT network FROM networks')).map(({ network }) => network));
	assert.equal(await tryToMake(makePerson({ network })), 'made');
	const [row] = (await askDesk('SELECT * FROM networks')).filter(({ network }) => !before.has(network));
	// Thousands of addresses have the same.
	assert.match(row.network, /^[0-9a-f]{5}$/);
	assert.equal(row.mixes, 1);
	await askDesk('UPDATE networks SET mixes = 60 WHERE network = ?', row.network);
	assert.equal(await tryToMake(makePerson({ network })), '429 too_much_today');
	await askDesk('UPDATE networks SET mixes = 1, bytes = 499999000 WHERE network = ?', row.network);
	assert.equal(await tryToMake(makePerson({ network })), '429 too_much_today');
	const answer = await makePerson({ network })('POST', '/api/v1/links', { body: makeSong().body });
	const wait = Number(answer.headers.get('Retry-After')) * 1000;
	assert.ok(Math.abs(Date.now() + wait - Math.ceil(Date.now() / day) * day) < 5000);
	assert.equal(await tryToMake(makePerson()), 'made');
	// The next day it begins anew, under another name.
	await askDesk("UPDATE today SET day = '2020-01-01'");
	assert.equal(await tryToMake(makePerson({ network })), 'made');
	const now = await askDesk('SELECT * FROM networks');
	assert.equal(now.length, 1);
	assert.notEqual(now[0].network, row.network);
	assert.equal(now[0].mixes, 1);
});

test('all songs together take no more room than was set aside for them', async () => {
	const song = makeSong();
	const { bytes } = song.body.sound;
	const ask = makePerson();
	const [{ bytes: taken }] = await askDesk('SELECT bytes FROM totals');
	await book(1, { bytes: 9_500_000_000 - taken - bytes });
	assert.equal(await tryToMake(ask, song), 'made');
	assert.equal(await tryToMake(ask, song), '507 full');
	await unbook();
	assert.equal(await tryToMake(ask, song), 'made');
	// Nor do more links than there is room for in their databases. One more mix has room on a link that is there.
	const link = await share(ask, song);
	const [{ links }] = await askDesk('SELECT links FROM totals');
	await book(2200 - links - 1, {});
	assert.equal(await tryToMake(ask, song), 'made');
	assert.equal(await tryToMake(ask, song), '507 full');
	assert.equal((await ask('POST', `/api/v1/links/${link.id}/mixes`, { body: song.body })).status, 201);
	await unbook();
	assert.deepEqual(await askDesk('SELECT links FROM totals'), [{ links: links + 1 }]);
});

test('a link that gets no place leaves nothing behind', async () => {
	await book(1, { bytes: 1e12 });
	const song = { title: 'x', version: { name: 'x', date: '' }, seconds: 1, bars: [], sections: [], waveform: '' };
	const times = { made: 0, until: Date.now() + hour, ends: Date.now() + day };
	const mix = { song, sounds: [{ kind: 'sound', bytes: 1000, sha256: '', place: 'nowhere', stems: [] }], ...times };
	assert.equal(await env.LINKS.getByName('noplace').begin('noplace', 'nobody', mix, '192.0.2.79', 1e12), 'full');
	assert.deepEqual(await getTables('noplace'), []);
	await unbook();
});

test('a network that asks too often waits a minute, and no other does', async () => {
	const [ask, other] = [makePerson(), makePerson()];
	const link = await share(other);
	const answers = await Promise.all(Array.from({ length: 25 }, () => ask('POST', '/api/v1/links', { body: 'x' })));
	const late = answers.filter(({ status }) => status === 429);
	assert.equal(late.length, 5);
	assert.ok(late.every(({ headers }) => headers.get('Retry-After') === '30'));
	assert.equal(await getReason(late[0]), 'too_often');
	const page = await ask('POST', `/s/${'A'.repeat(16)}/report`);
	assert.equal(page.status, 429);
	assert.match(await page.text(), /Too many requests came from your network. Wait a minute, then try again./);
	assert.equal(await tryToMake(other), 'made');
	// The list asks each of someone's links, so it counts like making one. Hearing songs is counted apart.
	assert.equal((await ask('GET', '/api/v1/links')).status, 429);
	assert.equal((await ask('GET', `/s/${link.id}`)).status, 200);
});

test('every address that people and Phazite ask for has its limit', async () => {
	const link = await share(makePerson());
	const [page, api] = [`/s/${link.id}`, `/api/v1/links/${link.id}`];
	const note = `${api}/notes/12345678`;
	const making = ['POST /api/v1/links', 'GET /api/v1/links', `POST ${api}/mixes`, `PUT ${api}/mixes/1/sound`];
	making.push('POST /api/v1/usage', 'POST /api/v1/crashes', 'GET /api/v1/crashes', 'GET /crashes', 'GET /usage/all');
	const writing = [`DELETE ${api}`, `DELETE ${api}/mixes/1`, `PUT ${note}`, `DELETE ${note}`, `PUT ${note}/done`];
	writing.push(`PUT ${note}/replies/12345678`, `DELETE ${note}/replies/12345678`);
	const reading = [`GET ${api}`, `GET ${api}/song`, `GET ${api}/notes`, `GET ${page}`, `GET ${page}/1.m4a`];
	reading.push('GET /usage', 'GET /api/v1/usage', `GET /api/v1/live?links=${link.id}`);
	const all = [
		[...making, `POST ${page}/report`],
		[...writing, `DELETE ${note}/done`],
		[...reading, `GET ${page}/report`],
	];
	for (const addresses of all) {
		const ask = makePerson();
		const getStatus = async (address) => (await ask(...address.split(' '))).status;
		// Asks for the first of them until that is too often, and then for each.
		const useUp = async () => {
			for (let count = 0; count < 40; ++count)
				if ((await Promise.all(Array(20).fill(addresses[0]).map(getStatus))).includes(429)) break;
			return Promise.all(addresses.map(getStatus));
		};
		let statuses = await useUp();
		// Once more if the minute was over in between.
		if (statuses.some((status) => status !== 429)) statuses = await useUp();
		assert.deepEqual(statuses, addresses.map(() => 429), addresses.join(', '));
	}
});

test('a place taken twice, as after a lost answer, is one', async () => {
	const desk = env.DESK.getByName('desk');
	const mix = { link: 'twice', owner: 'someone', title: '', version: '', bytes: 1000, made: 0, ends: Date.now() + day };
	const [before] = await askDesk('SELECT * FROM totals');
	const book = (number) => desk.book({ ...mix, number }, '192.0.2.78', 1e12);
	for (const number of [1, 1, 2, 2]) assert.equal(await book(number), undefined);
	const count = async () => (await askDesk('SELECT * FROM totals'))[0];
	assert.deepEqual(await count(), { ...before, links: before.links + 1, bytes: before.bytes + 2000 });
	for (let time = 0; time < 2; ++time) await desk.release('twice', [1]);
	assert.deepEqual(await count(), { ...before, links: before.links + 1, bytes: before.bytes + 1000 });
	for (let time = 0; time < 2; ++time) await desk.release('twice', [2]);
	assert.deepEqual(await count(), before);
	for (const number of [3, 4]) await book(number);
	await desk.release('twice');
	assert.deepEqual(await count(), before);
});

test('a song is reported so many times, and a few times a day from one network, and the page says so', async () => {
	const [link, other] = [await share(makePerson()), await share(makePerson())];
	const report = async (ask, { id } = link, text = 'No') => {
		const answer = await ask('POST', `/s/${id}/report`, { body: new URLSearchParams({ text }) });
		return [answer.status, / id="why"[^>]*>([^<]*)</.exec(await answer.text())?.[1]];
	};
	const [ann, ben] = [makePerson(), makePerson()];
	const fine = [200, undefined];
	for (let time = 0; time < 5; ++time) assert.deepEqual(await report(ann), fine);
	const tomorrow = 'Too many reports came from your network today. Try again tomorrow.';
	for (const song of [link, other]) assert.deepEqual(await report(ann, song), [429, tomorrow]);
	assert.deepEqual(await report(ben), fine);
	assert.deepEqual(await report(ben, link, ' '), [400, 'Your report has no text. Go back and write what is wrong.']);
	assert.deepEqual(await report(ben, link, 'x'.repeat(5000)), [413, 'Your report is too long. Go back and shorten it.']);
	const write = (count, id) =>
		askDesk(
			`INSERT INTO reports (made, link, title, reason, text, sender)
			SELECT 0, ?1, '', '', '', '' FROM (
				WITH RECURSIVE numbers (value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < ?2)
				SELECT value FROM numbers
			)`,
			...[id, count]
		);
	await write(13, link.id);
	assert.deepEqual(await report(ben), fine);
	assert.deepEqual(await report(ben), [409, 'This song has many reports already, so yours wasn’t added.']);
	assert.deepEqual(await report(ben, other), fine);
	const [{ reports }] = await askDesk('SELECT reports FROM totals');
	assert.equal(reports, 21);
	await write(5000 - reports, 'elsewhere');
	assert.deepEqual(await report(ben, other), [507, 'We can’t take more reports for now. Try again in a few days.']);
	await askDesk('DELETE FROM reports');
	assert.deepEqual(await askDesk('SELECT reports FROM totals'), [{ reports: 0 }]);
	// It is the server's fault where nothing else is said.
	const ours = 'Something went wrong on our side. Wait a minute, then load the page again.';
	await askDesk('ALTER TABLE reports RENAME TO lost');
	assert.deepEqual(await report(ben, other), [503, ours]);
	await askDesk('ALTER TABLE lost RENAME TO reports');
	assert.deepEqual(await report(ben, other), fine);
	await askDesk('DELETE FROM reports');
});

test('a report can be as long as the form says, in any writing', async () => {
	const link = await share(makePerson());
	const body = new URLSearchParams({ reason: 'other', text: '私'.repeat(4000), from: '私'.repeat(300) });
	assert.equal((await makePerson()('POST', `/s/${link.id}/report`, { body })).status, 200);
	const [{ text, sender }] = await askDesk('SELECT text, sender FROM reports WHERE link = ?', link.id);
	assert.deepEqual([text, sender], ['私'.repeat(4000), '私'.repeat(300)]);
	await askDesk('DELETE FROM reports');
});

//======================================================================================================================
// What the server does every hour.

test('a link that a report was right about goes within the hour', async () => {
	const ask = makePerson();
	const [link, other] = [await share(ask), await share(ask)];
	await ask('POST', `/s/${link.id}/report`, { body: new URLSearchParams({ text: 'It is mine' }) });
	await ask('POST', `/s/${other.id}/report`, { body: new URLSearchParams({ text: 'It is not mine' }) });
	await runHourly();
	assert.equal((await ask('GET', `/s/${link.id}`)).status, 200);
	await askDesk('UPDATE reports SET remove = 1 WHERE link = ?', link.id);
	assert.equal((await runHourly()).outcome, 'ok');
	assert.equal((await ask('GET', `/s/${link.id}`)).status, 404);
	assert.equal((await ask('GET', `/s/${other.id}`)).status, 200);
	assert.deepEqual(await getTables(link.id), []);
	assert.deepEqual(await getFiles(link.id), []);
	// The report stays, to know why.
	assert.equal((await askDesk('SELECT * FROM reports WHERE link = ?', link.id)).length, 1);
});

test('a link that a report was right about goes before those that are late', async () => {
	const ask = makePerson();
	const link = await share(ask);
	await book(60, { owner: 'late', ends: Date.now() - 3 * hour });
	await askDesk(
		`INSERT INTO reports (made, link, title, reason, text, sender, remove) VALUES (?, ?, '', '', '', '', 1)`,
		...[Date.now(), link.id]
	);
	const countLate = async () => (await askDesk("SELECT link FROM mixes WHERE owner = 'late'")).length;
	assert.equal((await runHourly()).outcome, 'ok');
	assert.equal((await ask('GET', `/s/${link.id}`)).status, 404);
	// So many go in an hour, and the others in the next.
	assert.equal(await countLate(), 11);
	assert.equal((await runHourly()).outcome, 'ok');
	assert.equal(await countLate(), 0);
});

test('what should have gone by itself, and didn’t, goes', async () => {
	const ask = makePerson();
	const [late, other] = [await share(ask), await share(ask)];
	await share(ask, makeSong(), other);
	const isLate = 'UPDATE mixes SET ends = ? WHERE link = ? AND number = 1';
	for (const { id } of [late, other]) await askDesk(isLate, Date.now() - 3 * hour, id);
	// A place without a link, as when the server stopped right between the two.
	await book(1, { owner: 'nolink', ends: Date.now() - 3 * hour });
	// One whose time has only just come goes by its link's own clock.
	await book(1, { owner: 'due', ends: Date.now() - hour });
	assert.equal((await runHourly()).outcome, 'ok');
	assert.equal((await askDesk("SELECT * FROM mixes WHERE owner = 'due'")).length, 1);
	await unbook('due');
	assert.equal((await ask('GET', `/s/${late.id}`)).status, 404);
	assert.deepEqual(await getTables(late.id), []);
	assert.deepEqual(await askDesk('SELECT * FROM mixes WHERE link IN (?, ?)', late.id, 'nolink1'), []);
	assert.deepEqual(await getTables('nolink1'), []);
	// Of a link with another mix, only this one.
	const { mixes } = await (await ask('GET', `/api/v1/links/${other.id}`)).json();
	assert.deepEqual(mixes.map(({ number }) => number), [2]);
	assert.equal((await ask('GET', `/s/${other.id}`)).status, 200);
	assert.deepEqual(await askDesk('SELECT number FROM mixes WHERE link = ?', other.id), [{ number: 2 }]);
	assert.equal((await getFiles(other.id)).length, 1);
	// A place for a mix that its link doesn't know.
	await askDesk("INSERT INTO mixes SELECT link, 9, owner, '', '', 1000, 0, 0 FROM mixes WHERE link = ?", other.id);
	assert.equal((await runHourly()).outcome, 'ok');
	assert.deepEqual(await askDesk('SELECT number FROM mixes WHERE link = ?', other.id), [{ number: 2 }]);
	assert.equal((await ask('GET', `/s/${other.id}`)).status, 200);
});

test('no sound stays in the bucket more than two days after its link', async () => {
	const link = await share(makePerson());
	const name = (daysAgo) => `until/${new Date(Date.now() - daysAgo * day).toISOString().slice(0, 10)}/x.m4a`;
	for (const daysAgo of [0, 1, 2, 3, 400]) await env.SONGS.put(name(daysAgo), 'x');
	await runHourly();
	const files = await getFiles();
	assert.deepEqual([0, 1, 2, 3, 400].filter((daysAgo) => files.includes(name(daysAgo))), [0, 1]);
	assert.ok(files.some((file) => file.includes(link.id)));
});

test('what networks sent is forgotten once the day is over, and reports after 90 days', async () => {
	await tryToMake(makePerson());
	await askDesk(
		`INSERT INTO reports (made, link, title, reason, text, sender)
		VALUES (?, 'old', '', '', '', ''), (?, 'new', '', '', '', '')`,
		...[Date.now() - 91 * day, Date.now() - 80 * day]
	);
	await runHourly();
	assert.ok((await askDesk('SELECT * FROM networks')).length > 0);
	await runHourly(Date.now() + day);
	assert.deepEqual(await askDesk('SELECT * FROM networks'), []);
	const getKept = async () => (await askDesk('SELECT link FROM reports')).map(({ link }) => link);
	const kept = await getKept();
	assert.ok(!kept.includes('old') && kept.includes('new'));
	// Also after a day on which nobody sent anything.
	await runHourly(Date.now() + 11 * day);
	assert.ok(!(await getKept()).includes('new'));
});

//======================================================================================================================
// Settings.

test('without uploads the server takes no new songs, and has the others as before', async () => {
	// As someone in a hurry writes it on a phone.
	const closed = await startServer({ vars: { UPLOADS: 'Off ' } });
	const answer = await closed.makePerson()('POST', '/api/v1/links', { body: makeSong().body });
	assert.equal(answer.status, 503);
	assert.equal(answer.headers.get('Retry-After'), null);
	assert.equal(await getReason(answer), 'uploads_off');
	assert.equal((await closed.makePerson()('GET', '/s/AAAAAAAAAAAAAAAA')).status, 404);
	const add = await closed.makePerson()('POST', '/api/v1/links/AAAAAAAAAAAAAAAA/mixes', { body: makeSong().body });
	assert.equal(await getReason(add), 'uploads_off');
	assert.deepEqual(await closed.askDesk('SELECT * FROM mixes'), []);
});

test('a mistyped setting stops new songs, and lifts no limit', async () => {
	const rooms = ['9,5', '', '-1'].map((STORE_GB) => ({ STORE_GB }));
	for (const vars of [...rooms, { LINK_DAYS: 'thirty' }, { UPLOAD_HOURS: '1h' }]) {
		const wrong = await startServer({ vars });
		assert.equal(await tryToMake(wrong.makePerson()), '503 try_again', JSON.stringify(vars));
		assert.deepEqual(await wrong.askDesk('SELECT * FROM mixes'), []);
	}
});

test('a link is over on its day, even if the clock is late', async () => {
	const ask = makePerson();
	const link = await share(ask);
	await askLink(link.id, 'UPDATE mixes SET ends = ?', Date.now() - 1);
	const [page, api] = [`/s/${link.id}`, `/api/v1/links/${link.id}`];
	for (const address of [page, `${page}/1.m4a`, api, `${api}/notes`, `${api}/song`])
		assert.equal((await ask('GET', address)).status, 404, address);
});

test('a link ends by itself on its day, with all it has', async () => {
	// Four seconds after it was made.
	const short = await startServer({ vars: { LINK_DAYS: String(4000 / day) } });
	const ask = short.makePerson();
	const link = await short.share(ask);
	await ask('PUT', `/api/v1/links/${link.id}/notes/12345678`, { body: { at: 1, text: 'One', name: '' } });
	assert.equal((await ask('GET', `/s/${link.id}`)).status, 200);
	assert.equal((await short.getFiles()).length, 1);
	await until(async () => (await short.getFiles()).length === 0, 'the sound is gone');
	assert.ok(Date.now() >= link.ends);
	await until(async () => (await short.getTables(link.id)).length === 0, 'the link is gone');
	assert.equal((await ask('GET', `/s/${link.id}`)).status, 404);
	assert.deepEqual(await short.askDesk('SELECT * FROM mixes'), []);
});

test('a link whose sound never comes goes too', async () => {
	const short = await startServer({ vars: { UPLOAD_HOURS: String(1500 / hour) } });
	const ask = short.makePerson();
	// One whose sound came has its day still.
	const other = await short.share(ask);
	const link = await make(ask, makeSong());
	const getState = async () => (await ask('GET', `/api/v1/links/${link.id}`)).status;
	assert.equal(await getState(), 200);
	await until(async () => (await getState()) === 404, 'the link is gone');
	assert.deepEqual(await short.askDesk('SELECT link FROM mixes'), [{ link: other.id }]);
	assert.equal((await ask('GET', `/s/${other.id}`)).status, 200);
});
