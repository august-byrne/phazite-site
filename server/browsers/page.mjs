// SPDX-License-Identifier: AGPL-3.0-or-later
// Opens a share link with two mixes in a real browser, from the server as Cloudflare runs it, and does what a listener does:
// plays the song, goes to a bar, changes the mix, leaves a note and replies to it. It is for what no other browser says:
// whether the song goes on without another press once the mix is changed, which a phone may refuse, whether nothing is heard
// then of how that mix starts, whether the page hears at once of what others write, and whether a form is in view whole,
// as each browser scrolls in its own way. And it opens the page with everyone's usage numbers, which its script draws.
// What fails says what happened on the page until then, and leaves a picture in the folder that PICTURES names, if one is.
// Needs ffmpeg and the server's pages (`npm run build`). Usage: node browsers/page.mjs <safari, iphone, iphone-18, firefox
// or webkit>

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { describeSong, writeSong } from '../test/mp4.js';
import { makeSong, startServer } from '../test/share.js';
import { startBrowser } from './driver.mjs';

/** So many that the song is far from its end after a minute: a simulated iPhone can take that long over one press. */
const bars = 200;
/** The mixes, the newest last, by how long a bar of each is, in seconds. */
const lengths = [2, 2.4];
/** What a mix starts with, for a tenth of a second, and nothing else has: a tone of so many Hz. */
const first = 5000;

/** The packets of sound in an Ogg file: all but the first two, which say what it has. */
function readPackets(ogg) {
	const packets = [];
	const parts = [];
	for (let page = 0; page < ogg.length; ) {
		let at = page + 27 + ogg[page + 26];
		for (const length of ogg.subarray(page + 27, at)) {
			parts.push(ogg.subarray(at, at + length));
			at += length;
			// A packet's last part is the first that isn't full.
			if (length < 255) packets.push(Buffer.concat(parts.splice(0)));
		}
		page = at;
	}
	return packets.slice(2);
}

/** A mix in a file like Phazite's: what ffmpeg says in an MP4 file of where the song starts hangs on its version. */
function makeMix(folder, name, barLength) {
	const file = path.join(folder, 'mix.opus');
	const seconds = bars * barLength;
	const tone = `if(lt(t,0.1),0.5*sin(2*PI*${first}*t),0.2*sin(2*PI*330*t))`;
	const source = ['-f', 'lavfi', '-i', `aevalsrc='${tone}|${tone}':s=48000:d=${seconds}`];
	execFileSync('ffmpeg', ['-v', 'error', '-y', ...source, '-c:a', 'libopus', '-b:a', '256k', file], { stdio: 'inherit' });
	const song = describeSong({ seconds });
	const packets = readPackets(readFileSync(file)).slice(0, song.packets.length);
	assert.equal(packets.length, song.packets.length);
	return makeSong({
		seconds,
		mix: name,
		file: writeSong({ ...song, packets }),
		bars: Array.from({ length: bars + 1 }, (_, bar) => bar * barLength),
		waveform: Buffer.alloc(bars * 8, 100).toString('base64'),
	});
}

/** Which mix is chosen, where the song is in it and what the time is, both in seconds. */
const look = `
	const chosen = document.querySelector('#mixes :checked + .name').textContent;
	return { chosen, at: document.querySelector('#sound').currentTime, time: performance.now() / 1000 };`;

/** Has the page keep what happens on it, the presses and what its player says: window.happened; and where the song was as
another mix was chosen last, and when: window.left. */
function keepWatch() {
	window.happened = [];
	const sound = document.querySelector('#sound');
	const player = 'play playing pause waiting stalled suspend error seeking seeked loadstart loadedmetadata canplay ended';
	const fingers = 'touchstart touchend touchcancel click contextmenu selectstart';
	for (const kind of `${fingers} ${player}`.split(' '))
		document.addEventListener(kind, ({ target }) => {
			const { paused, muted, readyState, currentTime } = sound;
			const state = [paused ? 'paused' : 'plays', `ready ${readyState}`, `at ${currentTime.toFixed(2)} s`];
			if (muted) state.push('muted');
			const time = Math.round(performance.now());
			window.happened.push(`${time} ms: ${kind} on ${target.id || target.localName} (${state.join(', ')})`);
		}, true);
	// Before the page hears of it.
	document.addEventListener('change', () => {
		window.left = { at: sound.currentTime, time: performance.now() / 1000 };
	}, true);
}

/** Has the page listen to what its player gives it, for the tone that the mixes start with: window.loudest is how loud that
was at most, in dB, since it was last set. */
function listen(done) {
	const context = new AudioContext();
	const listener = context.createAnalyser();
	listener.fftSize = 2048;
	listener.smoothingTimeConstant = 0;
	const levels = new Float32Array(listener.frequencyBinCount);
	const place = Math.round((arguments[0] * listener.fftSize) / context.sampleRate);
	// Not where no sound gets out: the player would stand still.
	setTimeout(() => {
		if (context.state !== 'running') return arguments[1](false);
		context.createMediaElementSource(document.querySelector('#sound')).connect(listener).connect(context.destination);
		window.loudest = -Infinity;
		setInterval(() => {
			listener.getFloatFrequencyData(levels);
			window.loudest = Math.max(window.loudest, levels[place]);
		}, 10);
		return arguments[1](true);
	}, 500);
}

/** Has the page keep when each reply to the open note came to show, by the computer's clock: window.shown. */
function watchReplies() {
	const card = document.querySelector('#card');
	window.shown = {};
	new MutationObserver(() => {
		for (const { textContent } of card.querySelectorAll('.replies .text')) window.shown[textContent] ??= Date.now();
	}).observe(card, { characterData: true, childList: true, subtree: true });
}

test('a share link in a real browser', async (t) => {
	const folder = mkdtempSync(path.join(os.tmpdir(), 'page-'));
	t.after(() => rmSync(folder, { recursive: true }));
	const server = await startServer();
	const maker = server.makePerson();
	const link = await server.share(maker, makeMix(folder, 'First mix', lengths[0]));
	await server.share(maker, makeMix(folder, 'Second mix', lengths[1]), link);
	const browser = await startBrowser(process.argv[2]);
	t.after(() => browser.quit());
	t.diagnostic(browser.title);

	const isPlaying = (from) => browser.waitFor(`
		const { paused, currentTime } = document.querySelector('#sound');
		return !paused && currentTime > arguments[0];`, from);
	const goToBar = (bar) => browser.run(`
		const slider = document.querySelector('#place');
		slider.value = String(arguments[0]);
		slider.dispatchEvent(new Event('input', { bubbles: true }));`, bar);
	const choose = (mix) => browser.click(`#mixes label:nth-of-type(${3 - mix})`);
	const notes = `/api/v1/links/${link.id}/notes`;
	/** What the server has, once it has all that the page sends. */
	const getNotes = async () => {
		await browser.waitFor("return !Object.keys(localStorage).some((name) => name.startsWith('phazite-unsent-'))");
		return (await (await maker('GET', notes)).json()).notes;
	};
	const open = async () => {
		await browser.open(link.page);
		await browser.run(`(${keepWatch})()`);
		await browser.waitFor("return document.querySelector('#sound').readyState > 0");
	};
	const say = async (t) => {
		for (const line of await browser.run('return window.happened?.splice(0) ?? []')) t.diagnostic(line);
		if (!process.env.PICTURES) return;
		mkdirSync(process.env.PICTURES, { recursive: true });
		await browser.photograph(path.join(process.env.PICTURES, `${process.argv[2]} ${t.name} ${Date.now()}.png`));
	};
	const part = (name, work) =>
		t.test(name, async (t) => {
			try {
				await work(t);
			} catch (error) {
				await say(t);
				throw error;
			}
		});

	await open();

	await part('a press plays it', async () => {
		await browser.click('#play');
		await isPlaying(0.3);
	});

	await part('it plays on in the other mix, from the same bar', async () => {
		await goToBar(17);
		await isPlaying(16 * lengths[1]);
		const before = await browser.run(look);
		await choose(1);
		const left = await browser.run('return window.left;');
		const from = (left.at / lengths[1]) * lengths[0];
		await isPlaying(from + 0.1);
		const now = await browser.run(look);
		const passed = now.time - left.time;
		assert.deepEqual([before.chosen, now.chosen], ['Second mix', 'First mix']);
		// It stood still until it had the other mix's sound, and has gone on from there: not from where it was in the mix
		// before, nor from the start.
		const isThere = now.at < from + passed + 0.2 && now.at > from / 2 + passed;
		assert.ok(isThere, `It is at ${now.at} s, ${passed} s after ${from} s.`);
	});

	await part('nothing is heard of how that starts', async (t) => {
		const isListening = await browser.runLater(`(${listen}).apply(null, arguments)`, first);
		if (!isListening) return t.skip('no sound gets out');
		const change = async () => {
			await browser.run('window.loudest = -Infinity;');
			for (const mix of [2, 1, 2, 1]) {
				await choose(mix);
				// Safari goes on for a while with what it had ready for the page to hear.
				await pause(2500);
			}
			return browser.run('return window.loudest;');
		};
		await browser.click('#play');
		if ((await change()) > -80) return t.skip('it hands on to the page what it only gets ready');
		await browser.click('#play');
		const loudest = await change();
		assert.ok(loudest < -80, `It is heard at ${loudest} dB.`);
		// It is there to be heard, though.
		await goToBar(1);
		await browser.waitFor('return window.loudest > -40');
	});

	await part('a note is where the song is', async () => {
		// Which waits there: a busy Mac may take seconds to press.
		if (await browser.run("return !document.querySelector('#sound').paused;")) await browser.click('#play');
		await goToBar(9);
		await browser.click('#add');
		await browser.type('#note-text', 'Louder here');
		await browser.click('#writing [type=submit]');
		await browser.waitFor("return document.querySelector('#count').textContent === '1'");
		const [note, ...others] = await getNotes();
		assert.equal(others.length, 0);
		assert.equal(note.text, 'Louder here');
		assert.equal(note.version, 'First mix');
		assert.ok(Math.abs(note.bar - 9) < 0.01, `It is at bar ${note.bar}.`);
	});

	await part('what others write is there at once', async () => {
		const [note] = await getNotes();
		await browser.run(`(${watchReplies})()`);
		// A page that only asks now and then has the second half a minute after the first.
		for (const text of ['Will do', 'Done']) {
			const sent = Date.now();
			const body = { text, name: 'Cleo' };
			assert.equal((await maker('PUT', `${notes}/${note.id}/replies/${randomUUID()}`, { body })).status, 200);
			const shown = await browser.waitFor('return window.shown[arguments[0]]', text);
			if (text === 'Done') assert.ok(shown - sent < 15_000, `It shows after ${shown - sent} ms.`);
		}
	});

	await part('a reply is written under its note', async () => {
		await browser.click('#card .reply');
		// Whole between the header and the dock: what a browser takes for in view may be behind that.
		const [header, form, dock] = await browser.run(`
			const read = (what) => document.querySelector(what).getBoundingClientRect();
			return [read('header').bottom, [read('#card form').top, read('#card form').bottom], read('.dock').top];`);
		assert.ok(form[0] >= header && form[1] <= dock, `The form is at ${form}, between ${header} and ${dock}.`);
		await browser.type('#card textarea', 'Thank you');
		await browser.click('#card [type=submit]');
		await browser.waitFor("return window.shown['Thank you']");
		const [{ replies }] = await getNotes();
		const what = replies.map(({ text, isFromOwner }) => [text, isFromOwner]);
		assert.deepEqual(what, [['Will do', true], ['Done', true], ['Thank you', false]]);
	});

	await part("everyone's usage numbers are drawn", async () => {
		const milliseconds = 24 * 60 * 60_000;
		const day = new Date(Date.now() - milliseconds).toISOString().slice(0, 10);
		const used = { minutes: { mixer: 90 }, commands: { 'edit.undo': 3 } };
		const body = { day, version: '0.2.0', system: 'Linux', crashed: false, ...used };
		// As many as it takes for everyone to see something, on the next day.
		for (let person = 0; person < 10; ++person)
			assert.equal((await server.makePerson()('POST', '/api/v1/usage', { body })).status, 204);
		await server.runHourly(Date.now() + milliseconds);
		await browser.open(new URL('/usage', link.page).href);
		await browser.waitFor("return document.querySelector('.dot') !== null");
		const drawn = await browser.run(`
			const read = (what) => [...document.querySelectorAll(what)].map((element) => element.textContent);
			const line = document.querySelector('.line').getBoundingClientRect();
			const dot = document.querySelector('.dot').getBoundingClientRect();
			const isIn = dot.left > line.left && dot.right < line.right && dot.top > line.top && dot.bottom < line.bottom;
			return { figures: read('.figure'), bars: read('.bars li'), isIn };`);
		assert.deepEqual(drawn, {
			figures: ['10', '1 h 30 min', '100%'],
			bars: ['Mixer100%', 'Undo100%', '0.2.0100%', 'Linux100%'],
			isIn: true,
		});
	});
});
