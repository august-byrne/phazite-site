// SPDX-License-Identifier: AGPL-3.0-or-later
// How Phazite is used: what it sends of a day, that only everyone's totals stay, and what anyone may see of them, and when.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readUsage } from '../src/day.ts';
import { runScript, Thing } from './page.js';
import { startServer } from './share.js';

const milliseconds = 24 * 60 * 60_000;
const getDay = (daysAgo) => new Date(Date.now() - daysAgo * milliseconds).toISOString().slice(0, 10);
const getReason = async (response) => (await response.json()).error;

const ownerKey = 'a password for the tests';
const { askUsage, env, fetch: fetchPage, makePerson, runHourly } = await startServer({ vars: { OWNER_KEY: ownerKey } });

/** What Phazite sends of yesterday, or with some of it changed. */
const count = (changes = {}) => ({
	day: getDay(1),
	version: '0.2.0',
	system: 'Windows 11',
	crashed: false,
	minutes: { playlist: 40, mixer: 5 },
	commands: { 'edit.undo': 12, 'transport.playStop': 30 },
	...changes,
});
/** Someone who has Phazite: it sends no key. */
const makeUser = (network) => makePerson({ key: '', ...(network && { network }) });
const send = (body, user = makeUser()) => user('POST', '/api/v1/usage', { body });
/** What everyone sees now. */
const getShown = async () => (await makeUser()('GET', '/api/v1/usage')).json();
/** The same as the server adds it up on this day, as if ten networks more had sent something on the one before. */
async function getTotals(now = Date.now()) {
	await askUsage("UPDATE today SET day = '2020-01-01'");
	await askUsage(`INSERT INTO networks SELECT 'other ' || key, 1 FROM json_each('${JSON.stringify(Array(10).fill(0))}')`);
	await env.USAGE.getByName('usage').forgetPast(now);
	return getShown();
}
/** The numbers in a page. */
const readData = (page) => JSON.parse(/<script[^>]*id="data"[^>]*>(.*?)<\/script>/s.exec(page)[1]);
async function forget() {
	for (const table of ['days', 'networks', 'today']) await askUsage(`DELETE FROM ${table}`);
	await askUsage('UPDATE shown SET summary = NULL');
}

test("someone's day is added to everyone's, and nothing else of it stays", async () => {
	const other = { version: '0.1.0', system: 'Linux', crashed: true, minutes: { playlist: 2 }, commands: { 'edit.undo': 1 } };
	assert.equal((await send(count(other))).status, 204);
	assert.equal((await send(count())).status, 204);
	assert.equal((await send(count({ day: getDay(2) }))).status, 204);
	// A row for each day, whoever sent it, and one for each network that lasts until the day is over. Its name stands for
	// thousands of addresses.
	assert.equal((await askUsage('SELECT * FROM days')).length, 2);
	const networks = await askUsage('SELECT * FROM networks');
	assert.equal(networks.length, 3);
	for (const { network } of networks) assert.match(network, /^[0-9a-f]{5}$/);

	assert.deepEqual(await getTotals(), {
		// Of the days after this one, not all has come yet.
		days: [{ day: getDay(2), people: 1 }],
		from: getDay(31),
		to: getDay(2),
		people: 3,
		crashed: 1,
		versions: [
			{ version: '0.2.0', people: 2, crashed: 0 },
			{ version: '0.1.0', people: 1, crashed: 1 },
		],
		systems: [
			{ system: 'Windows 11', people: 2 },
			{ system: 'Linux', people: 1 },
		],
		parts: [
			{ part: 'playlist', people: 3, minutes: 82 },
			{ part: 'mixer', people: 2, minutes: 10 },
		],
		commands: [
			{ command: 'edit.undo', people: 3, times: 25 },
			{ command: 'transport.playStop', people: 2, times: 60 },
		],
	});
	assert.equal((await askUsage('SELECT * FROM networks')).length, 0);
	await forget();
});

test('what everyone sees changes once a day, and only after a day on which ten networks sent something', async () => {
	const nothing = await getShown();
	assert.deepEqual([nothing.days, nothing.people, nothing.commands], [[], 0, []]);
	const users = Array.from({ length: 10 }, () => makeUser());
	const sendFrom = async (senders) => {
		for (const user of senders) assert.equal((await send(count({ day: getDay(3) }), user)).status, 204);
	};
	// Nine, however much one of them sends, and on two days: that may be the same nine.
	for (const days of [1, 2]) {
		await sendFrom([...users.slice(1), users[1]]);
		await runHourly(Date.now() + days * milliseconds);
		assert.deepEqual(await getShown(), nothing);
	}

	// Ten, but not before their day is over, whatever else comes in it.
	await sendFrom([...users, users[0]]);
	await runHourly(Date.now());
	assert.deepEqual(await getShown(), nothing);
	await runHourly(Date.now() + 3 * milliseconds);
	const shown = await getShown();
	assert.equal(shown.people, 31);
	assert.deepEqual(shown.days, [{ day: getDay(3), people: 31 }]);

	// Whoever looks before and after someone's numbers came sees the same.
	assert.equal((await send(count({ day: getDay(3), crashed: true, commands: { 'edit.redo': 7 } }))).status, 204);
	assert.deepEqual(await getShown(), shown);
	await runHourly(Date.now() + 4 * milliseconds);
	assert.deepEqual(await getShown(), shown);
	await forget();
});

test('what ten networks sent shows as soon as someone sends something on another day', async () => {
	for (let sent = 0; sent < 10; ++sent) assert.equal((await send(count({ day: getDay(3) }))).status, 204);
	assert.equal((await getShown()).people, 0);
	await askUsage("UPDATE today SET day = '2020-01-01'");
	assert.equal((await send(count({ day: getDay(2) }))).status, 204);
	assert.deepEqual((await getShown()).days, [{ day: getDay(3), people: 10 }]);
	await forget();
});

test('a job that runs late takes no day back', async () => {
	assert.equal((await send(count())).status, 204);
	const [today] = await askUsage('SELECT * FROM today');
	await runHourly(Date.now() - milliseconds);
	assert.deepEqual(await askUsage('SELECT * FROM today'), [today]);
	assert.equal((await askUsage('SELECT * FROM networks')).length, 1);
	await forget();
});

test('the numbers of someone who is alone with them show to whoever runs the server, and to nobody else', async () => {
	const user = makeUser();
	const nothing = await getShown();
	for (let days = 1; days <= 12; ++days) {
		assert.equal((await send(count({ crashed: days === 5 }), user)).status, 204);
		await runHourly(Date.now() + days * milliseconds);
	}
	assert.deepEqual(await getShown(), nothing);

	const ask = (password) =>
		user('GET', '/usage/all', password && { headers: { Authorization: `Basic ${Buffer.from(`me:${password}`).toString('base64')}` } });
	for (const response of [await ask(), await ask('another password for the tests')]) {
		assert.equal(response.status, 401);
		assert.match(response.headers.get('WWW-Authenticate'), /^Basic realm=/);
		assert.ok(!(await response.text()).includes('edit.undo'));
	}
	const answer = await ask(ownerKey);
	assert.equal(answer.status, 200);
	assert.equal(answer.headers.get('Cache-Control'), 'no-store');
	const page = await answer.text();
	const { days, to, people, crashed } = readData(page);
	// Yesterday's too, though not all of them has come.
	assert.deepEqual({ days, to, people, crashed }, { days: [{ day: getDay(1), people: 12 }], to: getDay(1), people: 12, crashed: 1 });
	// It says which numbers these are.
	assert.match(page, /This is all that has come so far/);
	assert.ok(!page.includes('It changes once a day at most'));
	assert.deepEqual(await getShown(), nothing);
	await forget();
});

test('what is no day of Phazite is refused, and nothing of it is added', async () => {
	const many = (names, name, amount = 1) =>
		Object.fromEntries(Array.from({ length: names }, (_, index) => [`${name}${'abcdefghij'[index % 10]}${'x'.repeat(index / 10)}`, amount]));
	const refused = [
		[{ day: undefined }, '400 bad_request'],
		[{ day: getDay(-2) }, '400 bad_request'],
		[{ day: getDay(13) }, '400 bad_request'],
		[{ day: `${getDay(1)}T00` }, '413 too_big'],
		[{ version: 'the best' }, '400 bad_request'],
		[{ version: 2 }, '400 bad_request'],
		[{ system: undefined }, '400 bad_request'],
		[{ crashed: 'yes' }, '400 bad_request'],
		[{ minutes: [] }, '400 bad_request'],
		[{ minutes: { playlist: -1 } }, '400 bad_request'],
		[{ minutes: { playlist: 1.5 } }, '400 bad_request'],
		[{ minutes: { playlist: 1441 } }, '400 bad_request'],
		[{ minutes: { playlist: 1000, mixer: 1000 } }, '400 bad_request'],
		[{ minutes: many(31, 'a') }, '413 too_big'],
		[{ commands: undefined }, '400 bad_request'],
		[{ commands: { 'edit.undo': '12' } }, '400 bad_request'],
		[{ commands: { 'edit.undo': 100_001 } }, '400 bad_request'],
		[{ commands: many(501, 'edit.') }, '413 too_big'],
	];
	for (const [changes, why] of refused) {
		const response = await send(count(changes));
		assert.equal(`${response.status} ${await getReason(response)}`, why, JSON.stringify(changes).slice(0, 80));
	}
	assert.equal((await makeUser()('POST', '/api/v1/usage', { body: 'playlist=40' })).status, 400);
	assert.equal((await makeUser()('POST', '/api/v1/usage', { body: 'x'.repeat(33 * 1024) })).status, 413);
	assert.equal((await makeUser()('DELETE', '/api/v1/usage')).status, 405);
	assert.deepEqual(await askUsage('SELECT * FROM days'), []);
});

test("a day is taken once it is over somewhere, and for ten days", () => {
	const isTaken = (day, now) => {
		try {
			return readUsage(count({ day }), Date.parse(now)).day === day;
		} catch (error) {
			assert.equal(error.reason, 'bad_request');
			return false;
		}
	};
	// It ends first on the islands that are 14 hours ahead, and the tenth day after it last at sea, 12 hours behind.
	assert.ok(!isTaken('2026-12-30', '2026-12-30T09:59Z'));
	assert.ok(isTaken('2026-12-30', '2026-12-30T10:00Z'));
	assert.ok(isTaken('2026-12-30', '2027-01-10T12:00Z'));
	assert.ok(!isTaken('2026-12-30', '2027-01-10T12:01Z'));
	assert.ok(!isTaken('2026-02-30', '2026-03-05T00:00Z'));
	assert.ok(isTaken('2028-02-29', '2028-03-05T00:00Z'));
});

test('names it does not know are left out, but for commands, which a newer Phazite may have', async () => {
	const minutes = '{"playlist":1,"mixer":0,"lunch":1440,"constructor":1440,"__proto__":1440}';
	const long = `edit.${'n'.repeat(60)}`;
	const commands = `{"edit.new":2,"constructor":3,"__proto__":4,"edit.<b>":5,"read me":6,".undo":7,"${long}":8}`;
	const body = JSON.stringify(count({ system: '<b>Amiga</b>' }))
		.replace(/"minutes":{.*?}/, `"minutes":${minutes}`)
		.replace(/"commands":{.*?}/, `"commands":${commands}`);
	// Twice, as the second is added to what the first left.
	for (const user of [makeUser(), makeUser()]) assert.equal((await user('POST', '/api/v1/usage', { body })).status, 204);
	const { systems, parts, commands: used } = await getTotals();
	assert.deepEqual(systems, [{ system: 'Other', people: 2 }]);
	assert.deepEqual(parts, [{ part: 'playlist', people: 2, minutes: 2 }]);
	assert.deepEqual(used, [{ command: 'edit.new', people: 2, times: 4 }]);
	await forget();
});

test('made-up names push out no command that Phazite has, nor a version that people use', async () => {
	const names = (from) => Object.fromEntries(Array.from({ length: 500 }, (_, index) => [`edit.n${from + index}`, 1]));
	// Two people have a command that this server doesn't know yet, and a version it hasn't heard of.
	for (let person = 0; person < 2; ++person)
		assert.equal((await send(count({ version: '0.3.0', commands: { 'edit.brandNew': 1 } }))).status, 204);
	for (const from of [0, 500, 1000]) assert.equal((await send(count({ commands: names(from) }))).status, 204);
	for (let version = 0; version < 60; ++version)
		assert.equal((await send(count({ version: `1.0.${version}`, commands: {} }))).status, 204);
	assert.equal((await send(count({ version: '0.3.1' }))).status, 204);

	const { commands, versions, people } = await getTotals();
	assert.equal(people, 66);
	const used = new Map(commands.map(({ command, people }) => [command, people]));
	assert.deepEqual(['edit.brandNew', 'edit.undo', 'transport.playStop'].map((name) => used.get(name)), [2, 1, 1]);
	assert.equal(commands.length, 2 + 100);
	assert.deepEqual(versions.slice(0, 2), [
		{ version: '0.2.0', people: 3, crashed: 0 },
		{ version: '0.3.0', people: 2, crashed: 0 },
	]);
	assert.equal(versions.length, 50);
	assert.ok(versions.some(({ version }) => version === '0.3.1'));
	// The day itself keeps no more of them either.
	const [{ totals }] = await askUsage('SELECT totals FROM days');
	const kept = JSON.parse(totals);
	assert.deepEqual([Object.keys(kept.commands).length, Object.keys(kept.versions).length], [2 + 100, 50]);

	// Nor do those of several days make what everyone sees any longer.
	for (const day of [getDay(2), getDay(3)]) assert.equal((await send(count({ day, commands: names(2000) }))).status, 204);
	assert.equal((await send(count({ day: getDay(4), commands: names(3000) }))).status, 204);
	for (let version = 0; version < 40; ++version)
		assert.equal((await send(count({ day: getDay(4), version: `2.0.${version}` }))).status, 204);
	const more = await getTotals();
	assert.equal(more.commands.length, 2 + 100);
	assert.equal(more.versions.length, 50);
	await forget();
});

test('one network sends ten in a day', async () => {
	const user = makeUser('192.0.2.80');
	for (let sent = 0; sent < 10; ++sent) assert.equal((await send(count(), user)).status, 204);
	const answer = await send(count(), user);
	assert.equal(await getReason(answer), 'too_much_today');
	assert.ok(Number(answer.headers.get('Retry-After')) > 0);
	assert.equal((await getTotals()).people, 10);
	await forget();
});

test('a network has another name on another day, and sends only so much in a minute', async () => {
	const user = makeUser('192.0.2.82');
	const getName = async () => (await askUsage('SELECT network FROM networks'))[0].network;
	await send(count(), user);
	const before = await getName();
	await runHourly(Date.now() + milliseconds);
	await send(count(), user);
	assert.notEqual(await getName(), before);

	// What is refused as no day counts too. Once more if the minute was over in between.
	let reasons = [];
	for (let time = 0; time < 2 && !reasons.includes('too_often'); ++time) {
		const answers = await Promise.all(Array.from({ length: 21 }, () => send('no day', user)));
		reasons = await Promise.all(answers.map(getReason));
	}
	assert.deepEqual([...new Set(reasons)].sort(), ['bad_request', 'too_often']);
	await forget();
});

test('only programs send numbers, not the pages of any site that its visitors open', async () => {
	for (const headers of [{ Origin: 'https://example.com' }, { Origin: 'null' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
		const answer = await makeUser()('POST', '/api/v1/usage', { body: count(), headers });
		assert.equal(`${answer.status} ${await getReason(answer)}`, '403 not_yours', JSON.stringify(headers));
	}
	assert.deepEqual(await askUsage('SELECT * FROM days'), []);
});

test('the totals are of 30 days, and the days shown of 90', async () => {
	const totals = JSON.stringify({ versions: { '0.1.0': [2, 1] }, systems: { Linux: [2, 0] }, minutes: { mixer: [1, 9] }, commands: {} });
	for (const daysAgo of [92, 91, 60, 32, 31, 3, 2, 1])
		await askUsage('INSERT INTO days VALUES (?, 2, 1, ?)', Number(getDay(daysAgo).replaceAll('-', '')), totals);
	await askUsage("INSERT INTO today VALUES ('2020-01-01', 'salt')");
	const { days, from, to, people, crashed, parts, systems } = await getTotals();
	// Those since then add up, though not all of the newest has come. That doesn't show as a day with few people.
	assert.deepEqual(days.map(({ day }) => day), [91, 60, 32, 31, 3, 2].map(getDay));
	assert.deepEqual([from, to], [31, 2].map(getDay));
	assert.deepEqual([people, crashed], [8, 4]);
	assert.deepEqual(parts, [{ part: 'mixer', people: 4, minutes: 36 }]);
	assert.deepEqual(systems, [{ system: 'Linux', people: 8 }]);
	await forget();
});

test('the page has the same numbers, for everyone', async () => {
	await send(count());
	await getTotals();
	const page = await makeUser()('GET', '/usage');
	assert.equal(page.status, 200);
	assert.match(page.headers.get('Content-Type'), /^text\/html/);
	assert.equal(page.headers.get('Cache-Control'), 'private, no-cache');
	const text = await page.text();
	assert.equal(readData(text).people, 1);
	assert.deepEqual(readData(text), await getShown());
	assert.match(text, /It changes once a day at most/);
	assert.equal((await fetchPage('http://share.example/usage')).status, 308);
	await forget();
});

test('the page draws what there is, and says so where there is nothing', async () => {
	const draw = async (summary) => {
		const names = new Thing('script', JSON.stringify({ 'edit.undo': 'Undo' }));
		const data = new Thing('script', JSON.stringify(summary));
		// The line of days is drawn once the browser has given it a size, which the checks in browsers wait for.
		const place = await runScript('usage', { names, data }, { ResizeObserver: class { observe() {} } });
		return { text: place.textContent, titles: place.find('h2').map(({ textContent }) => textContent), figures: place.find('strong').map(({ textContent }) => textContent) };
	};
	const nothing = await getShown();
	assert.deepEqual(await draw(nothing), { text: 'There are no numbers yet.', titles: [], figures: [] });

	const used = {
		...nothing,
		days: ['2026-11-20', '2026-12-01', '2026-12-28'].map((day) => ({ day, people: 30 })),
		...{ from: '2026-11-29', to: '2026-12-28', people: 60, crashed: 15 },
		versions: [{ version: '0.2.0', people: 60, crashed: 15 }],
		systems: [{ system: 'Linux', people: 60 }],
		parts: [{ part: 'mixer', people: 60, minutes: 5400 }],
		commands: [{ command: 'edit.undo', people: 30, times: 75 }],
	};
	const { titles, figures } = await draw(used);
	assert.deepEqual(titles.slice(3), ['People a day', 'Where the time goes', 'Commands', 'Versions', 'Systems']);
	// Sixty on two of the thirty days.
	assert.deepEqual(figures, ['2', '1 h 30 min', '75%']);

	// After thirty days without any, the days before still show, and no figure is made of nothing.
	const paused = await draw({ ...nothing, days: used.days.slice(0, 1), from: used.from, to: used.to });
	assert.match(paused.text, /^There are no numbers from the 30 days until Dec 28, 2026\./);
	assert.deepEqual([paused.titles, paused.figures], [['People a day'], []]);
	assert.ok(!paused.text.includes('NaN'));
});
