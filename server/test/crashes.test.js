// SPDX-License-Identifier: AGPL-3.0-or-later
// Where Phazite stopped: the reports it sends, that only whoever runs the server reads them, and the page they do it on.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runScript } from './page.js';
import { startServer } from './share.js';

const milliseconds = 24 * 60 * 60_000;
const ownerKey = 'a password for the tests';
const getReason = async (response) => (await response.json()).error;

const { askCrashes, makePerson, runHourly, share } = await startServer({ vars: { OWNER_KEY: ownerKey } });

/** A report as Phazite writes it. */
const write = ({ version = '0.2.0 (4417d19)', places = ['libc.so.6+0x9fd3c', 'Phazite+0x12ab', 'Phazite+0x3400'], more = '' } = {}) =>
	[
		'Phazite crash report',
		'',
		`Version: ${version}`,
		'System: Linux',
		'What happened: SIGABRT',
		more,
		'Where:',
		...places.map((place) => `  ${place}`),
		'',
	].join('\n');
const makeUser = (network) => makePerson({ key: '', ...(network && { network }) });
const send = (body, user = makeUser()) => user('POST', '/api/v1/crashes', { body, headers: { 'Content-Type': 'text/plain' } });
/** Asks as a browser does once a password was typed into it. */
const asOwner = (address, password = ownerKey, user = makeUser()) =>
	user('GET', address, { headers: { Authorization: `Basic ${Buffer.from(`me:${password}`).toString('base64')}` } });
const getReports = async () => (await asOwner('/api/v1/crashes')).json();
const getGroups = async () => (await getReports()).groups;
const forget = () => Promise.all(['crashes', 'networks'].map((table) => askCrashes(`DELETE FROM ${table}`)));

test('reports are kept by version and by where in Phazite it stopped', async () => {
	assert.deepEqual(await getReports(), { groups: [], places: 0 });
	const getToday = () => Math.floor(Date.now() / milliseconds) * milliseconds;
	const before = getToday();
	for (const libc of ['0x100', '0x200', '0x300', '0x400'])
		assert.equal((await send(write({ places: [`libc.so.6+${libc}`, 'Phazite+0x12ab', 'Phazite+0x3400'] }))).status, 204);
	await send(write({ version: '0.3.0 (0123456)' }));
	await send(write({ places: ['My Audio Driver.dll+0x44', 'ntdll.dll+0x4cc91'] }));
	await send(write({ places: ['ntdll.dll+0x4cc91', 'PhaziteHelper.dll+0x1', 'Phazite.exe+0x1a2b3c', 'Phazite.exe+0x1'] }));
	await send('It just stopped.');

	const { groups, places } = await getReports();
	assert.deepEqual(
		groups.map(({ version, place, count }) => [version, place, count]),
		[
			['Unknown', 'Unknown', 1],
			['0.2.0 (4417d19)', 'Phazite.exe+0x1a2b3c', 1],
			['0.2.0 (4417d19)', 'My Audio Driver.dll+0x44', 1],
			['0.3.0 (0123456)', 'Phazite+0x12ab', 1],
			['0.2.0 (4417d19)', 'Phazite+0x12ab', 4],
		]
	);
	assert.equal(places, 5);
	const { first, last, texts } = groups.at(-1);
	// The day alone, not the time: with it, someone could look for whose report it is.
	assert.ok(first >= before && last >= first && last <= getToday());
	assert.deepEqual([first % milliseconds, last % milliseconds], [0, 0]);
	// The three newest of them, word for word.
	assert.deepEqual(
		texts,
		['0x400', '0x300', '0x200'].map((libc) => write({ places: [`libc.so.6+${libc}`, 'Phazite+0x12ab', 'Phazite+0x3400'] }).trim())
	);
	await forget();
});

test('nobody else reads them, nor finds the password by trying', async () => {
	await send(write());
	for (const address of ['/crashes', '/api/v1/crashes']) {
		for (const response of [await makeUser()('GET', address), await asOwner(address, 'another password for the tests')]) {
			assert.equal(response.status, 401);
			assert.match(response.headers.get('WWW-Authenticate'), /^Basic realm=/);
			assert.ok(!(await response.text()).includes('Phazite+0x12ab'));
		}
		// Someone with a key of Phazite's has none for this.
		assert.equal((await makePerson()('GET', address)).status, 401);
		assert.equal((await asOwner(address)).status, 200);
	}
	const right = await asOwner('/api/v1/crashes');
	assert.equal(right.headers.get('Cache-Control'), 'no-store');
	assert.ok((await right.text()).includes('Phazite+0x12ab'));
	// The page itself has none of it: its script asks for them.
	assert.ok(!(await (await asOwner('/crashes')).text()).includes('Phazite+0x12ab'));

	// After so many tries in a minute, the right one opens nothing either. Once more if the minute was over in between.
	const guesser = makeUser();
	let statuses = [];
	for (let time = 0; time < 2 && statuses.at(-1) !== 429; ++time) {
		const tries = await Promise.all(Array.from({ length: 21 }, (_, index) => asOwner('/api/v1/crashes', `guess ${index}`, guesser)));
		statuses = tries.map(({ status }) => status);
		assert.ok(statuses.every((status) => status === 401 || status === 429));
		for (const address of ['/api/v1/crashes', '/crashes']) statuses.push((await asOwner(address, ownerKey, guesser)).status);
	}
	assert.deepEqual(statuses.slice(-2), [429, 429]);
	await forget();
});

test('the page says what is wrong with the password that was set', async () => {
	const long = 'twenty letters long.';
	for (const [set, given, status] of [
		[undefined, '', 503],
		['', '', 503],
		[long.slice(1), long.slice(1), 503],
		[`  ${long.slice(1)}\n`, long.slice(1), 503],
		[long, long, 200],
		// It is easily pasted with more than itself, here as there.
		[`${long} \n`, long, 200],
		[long, ` ${long}`, 200],
	]) {
		const { makePerson: makeOther } = await startServer({ ...(set !== undefined && { vars: { OWNER_KEY: set } }) });
		const ask = makeOther({ key: '' });
		const page = await asOwner('/crashes', given, ask);
		const answer = await asOwner('/api/v1/crashes', given, ask);
		assert.deepEqual([page.status, answer.status], [status, status], JSON.stringify(set));
		if (status === 200) continue;
		assert.match(await page.text(), /a password of at least 20 letters, and none is set/);
		assert.equal(await getReason(answer), 'no_password');
		// Reports are kept nonetheless.
		assert.equal((await ask('POST', '/api/v1/crashes', { body: write() })).status, 204);
	}
});

test("songs' pages work for whoever's browser has the password", async () => {
	const { id } = await share(makePerson());
	assert.equal((await asOwner(`/api/v1/links/${id}/notes`)).status, 200);
	assert.equal((await asOwner(`/s/${id}`)).status, 200);
});

test('a report that is none is refused, and one can do no harm on the page', async () => {
	for (const [body, why] of [
		['', '400 bad_request'],
		[' \n ', '400 bad_request'],
		[Buffer.from([0xff, 0xfe]), '400 bad_request'],
		['x'.repeat(4001), '413 too_big'],
		['語'.repeat(5000), '413 too_big'], // three bytes each
		[`${' '.repeat(13_000)}It stopped.`, '413 too_big'],
	]) {
		const response = await send(body);
		assert.equal(`${response.status} ${await getReason(response)}`, why);
	}
	assert.equal((await send('x'.repeat(4000))).status, 204);
	const text = write({ version: '</script><script>alert(1)</script>', more: '<img src=x onerror=alert(1)>' });
	await send(text);
	const [group] = await getGroups();
	assert.equal(group.version, '</script><script>alert(1)</script>');
	// It stands there as text: the page has no more of it than the script puts in as such.
	const place = await draw({ groups: [group], places: 1 });
	const [summary] = place.find('summary');
	assert.equal(summary.textContent, `Phazite+0x12ab1 report${writeDate(group.last)} · ${group.version}`);
	assert.deepEqual(place.find('pre').map(({ inside }) => inside), [[text.trim()]]);
	await send(write({ places: [`${'x'.repeat(200)}.dll+0x1`] }));
	assert.equal((await getGroups())[0].place, 'x'.repeat(120));
	await forget();
});

/** What the page's script makes of these reports, or of an answer that has none. */
const draw = (reports) =>
	runScript('crashes', {}, {
		fetch: async (address) => {
			assert.equal(address, '/api/v1/crashes');
			return reports ? Response.json(reports) : new Response('', { status: 503 });
		},
	});
const writeDate = (day) => new Date(day).toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

test('the page shows each place with its newest reports, and says what it leaves out', async () => {
	const [first, last] = [Date.UTC(2026, 11, 3), Date.UTC(2026, 11, 29)];
	const group = { version: '0.2.0 (4417d19)', place: 'Phazite.exe+0x1a2b3c', count: 12, first, last, texts: ['one', 'two', 'three'] };
	const place = await draw({ groups: [group, { ...group, place: 'driver.dll+0x1', count: 1, first: last, texts: ['four'] }], places: 7 });
	const [one, two] = place.find('details');
	assert.equal(one.find('summary')[0].textContent, 'Phazite.exe+0x1a2b3c12 reportsDec 3\u2009–\u200929, 2026 · 0.2.0 (4417d19)');
	assert.deepEqual(one.find('pre').map(({ textContent }) => textContent), ['one', 'two', 'three']);
	assert.match(two.find('summary')[0].textContent, /^driver.dll\+0x11 reportDec 29, 2026 · /);
	assert.equal(place.inside.at(-1).textContent, '5 older places aren’t shown.');

	// Each can be copied, for whoever looks for the fault.
	let copied = '';
	Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => void (copied = text) } });
	const button = two.find('button')[0];
	assert.equal(button.textContent, 'Copy');
	await button.listeners.click();
	assert.deepEqual([copied, button.textContent], ['four', 'Copied']);

	const some = await draw({ groups: [group], places: 2 });
	assert.equal(some.inside.at(-1).textContent, '1 older place isn’t shown.');
	assert.equal((await draw({ groups: [group], places: 1 })).inside.length, 1);
	assert.equal((await draw({ groups: [], places: 0 })).textContent, 'None have come.');
	assert.match((await draw(undefined)).textContent, /^The reports couldn’t be read\./);
});

test('it has room for 200 places, and finds them by an index', async () => {
	await askCrashes(
		`INSERT INTO crashes (made, version, place, text) SELECT value, 'v', 'Phazite+0x' || value, 'report ' || value FROM (
			WITH RECURSIVE numbers (value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < 5000)
			SELECT value FROM numbers
		)`
	);
	const { groups, places } = await getReports();
	assert.equal(places, 5000);
	assert.equal(groups.length, 200);
	assert.deepEqual([groups[0].place, groups.at(-1).place], ['Phazite+0x5000', 'Phazite+0x4801']);
	assert.deepEqual(groups[0].texts, ['report 5000']);
	// Going through all of them for each place would read a fifth of what all databases may read in a day.
	for (const query of [
		'SELECT version, place, count(*), min(made), max(made) FROM crashes GROUP BY version, place',
		"SELECT text FROM crashes WHERE version = 'v' AND place = 'p' ORDER BY made DESC, number DESC LIMIT 3",
	]) {
		const steps = (await askCrashes(`EXPLAIN QUERY PLAN ${query}`)).map(({ detail }) => detail);
		assert.ok(steps.every((step) => step.includes('INDEX places')), steps.join('; '));
	}
	await forget();
});

test('only programs send reports, not the pages of any site that its visitors open', async () => {
	for (const headers of [{ Origin: 'https://example.com' }, { 'Sec-Fetch-Site': 'same-origin' }]) {
		const answer = await makeUser()('POST', '/api/v1/crashes', { body: write(), headers });
		assert.equal(`${answer.status} ${await getReason(answer)}`, '403 not_yours', JSON.stringify(headers));
	}
	assert.equal((await getReports()).places, 0);
});

test('one network sends ten in a day, the oldest make room, and all of them go after half a year', async () => {
	const user = makeUser('192.0.2.81');
	const answers = [];
	for (let sent = 0; sent < 11; ++sent) answers.push(await send(write(), user));
	assert.deepEqual(answers.slice(0, 10).map(({ status }) => status), Array(10).fill(204));
	assert.equal(await getReason(answers[10]), 'too_much_today');

	await askCrashes("INSERT INTO crashes VALUES (6000, 0, 'old', 'old', 'old')");
	await send(write({ version: 'the newest' }));
	// It is the 6001st, and 5000 have room.
	assert.deepEqual((await askCrashes('SELECT number FROM crashes')).map(({ number }) => number), [6000, 6001]);
	await askCrashes('UPDATE crashes SET made = ? WHERE number = 6001', Date.now() - 170 * milliseconds);
	await runHourly(Date.now() + milliseconds);
	assert.deepEqual((await askCrashes('SELECT number FROM crashes')).map(({ number }) => number), [6001]);
	assert.deepEqual(await askCrashes('SELECT * FROM networks'), []);
	await runHourly(Date.now() + 11 * milliseconds);
	assert.deepEqual(await askCrashes('SELECT * FROM crashes'), []);
	await forget();
});
