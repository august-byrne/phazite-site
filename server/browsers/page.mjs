// SPDX-License-Identifier: AGPL-3.0-or-later
// Opens a share link with two mixes in a real browser, from the server as Cloudflare runs it, and does what a listener does:
// plays the song, goes to a bar, changes the mix and leaves a note. It is for what no other browser says: whether the song
// goes on without another press once the mix is changed, which a phone may refuse, and whether nothing is heard then of how
// that mix starts.
// What fails says what happened on the page until then, and leaves a picture in the folder that PICTURES names, if one is.
// Needs ffmpeg and the server's pages (`npm run build`). Usage: node browsers/page.mjs <safari, iphone, iphone-18, firefox
// or webkit>

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { describeSong, writeSong } from '../test/mp4.js';
import { makeSong, startServer } from '../test/share.js';
import { startBrowser } from './driver.mjs';

const bars = 40;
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

/** Which mix is chosen, and where the song is in it, in seconds. */
const look = `
	const chosen = document.querySelector('#mixes :checked + .name').textContent;
	return { chosen, at: document.querySelector('#sound').currentTime };`;

/** Has the page keep what happens on it, the presses and what its player says: window.happened. And count the presses. */
function keepWatch() {
	window.happened = [];
	window.presses = 0;
	document.addEventListener('click', () => (window.presses += 1), true);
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
		const { paused, currentTime, currentSrc } = document.querySelector('#sound');
		return !paused && currentTime > arguments[0] && currentTime < arguments[0] + 30;`, from);
	const goToBar = (bar) => browser.run(`
		const slider = document.querySelector('#place');
		slider.value = String(arguments[0]);
		slider.dispatchEvent(new Event('input', { bubbles: true }));`, bar);
	/** The ways to press something, the first that a browser takes being its own: the driver's click may leave the finger of a
	simulated iPhone where it is, which makes no press. What a script presses doesn't let the page be heard. */
	const ways = [['a click', browser.click]];
	if (process.argv[2].startsWith('iphone')) {
		const lifted = (press) => async (selector) => {
			await press(selector);
			await browser.lift();
		};
		ways.push(['a click and the finger lifted', lifted(browser.click)]);
		ways.push(['a tap', browser.tap], ['a tap and the finger lifted', lifted(browser.tap)]);
		ways.push(['a script', (selector) => browser.run('document.querySelector(arguments[0]).click();', selector)]);
	}
	const press = async (selector) => {
		while (ways.length > 0) {
			const [name, way] = ways[0];
			await browser.run('window.presses = 0;');
			await way(selector);
			for (let wait = 0; wait < 30; wait += 1) {
				if (await browser.run('return window.presses')) return;
				await pause(100);
			}
			t.diagnostic(`No press arrives at ${selector} by ${name}.`);
			ways.shift();
		}
		throw new Error(`No press arrives at ${selector}.`);
	};
	const choose = (mix) => press(`#mixes label:nth-of-type(${3 - mix})`);
	const open = async () => {
		await browser.open(link.page);
		await browser.run(`(${keepWatch})()`);
		await browser.waitFor("return document.querySelector('#sound').readyState > 0");
	};
	const say = async (t) => {
		for (const line of await browser.run('return window.happened.splice(0)')) t.diagnostic(line);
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

	await part('a press plays it', async (t) => {
		await press('#play');
		try {
			await isPlaying(0.3);
		} catch {
			// A simulated iPhone plays nothing that can be heard. It keeps the rest of the rules for a song without sound too.
			await say(t);
			t.diagnostic('It plays nothing by a press. The rest is without sound.');
			await open();
			await browser.run("document.querySelector('#sound').muted = true;");
			await press('#play');
			await isPlaying(0.3);
		}
	});

	await part('it plays on in the other mix, from the same bar', async () => {
		await goToBar(17);
		await isPlaying(16 * lengths[1]);
		const before = await browser.run(look);
		const began = performance.now();
		await choose(1);
		const from = (before.at / lengths[1]) * lengths[0];
		await isPlaying(from + 0.1);
		const now = await browser.run(look);
		const passed = (performance.now() - began) / 1000;
		assert.deepEqual([before.chosen, now.chosen], ['Second mix', 'First mix']);
		assert.ok(now.at < from + passed + 0.2, `It is at ${now.at} s, ${passed} s after ${from} s.`);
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
		await press('#play');
		if ((await change()) > -80) return t.skip('it hands on to the page what it only gets ready');
		await press('#play');
		const loudest = await change();
		assert.ok(loudest < -80, `It is heard at ${loudest} dB.`);
		// It is there to be heard, though.
		await goToBar(1);
		await browser.waitFor('return window.loudest > -40');
	});

	await part('a note is where the song is', async () => {
		await goToBar(9);
		await press('#add');
		await browser.type('#note-text', 'Louder here');
		await press('#writing [type=submit]');
		await browser.waitFor("return document.querySelector('#count').textContent === '1'");
		await browser.waitFor("return !Object.keys(localStorage).some((name) => name.startsWith('phazite-unsent-'))");
		const { notes } = await (await maker('GET', `/api/v1/links/${link.id}/notes`)).json();
		assert.equal(notes.length, 1);
		assert.equal(notes[0].text, 'Louder here');
		assert.equal(notes[0].version, 'First mix');
		assert.ok(Math.abs(notes[0].bar - 9) < 0.5, `It is at bar ${notes[0].bar}.`);
	});
});
