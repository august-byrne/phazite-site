// SPDX-License-Identifier: AGPL-3.0-or-later
// How a browser plays one Opus sound from different kinds of files: how long it says that each is, and where in the song
// the sound that is heard after a jump is. Notes hang on that, so it decides which kind of file a share link has. The
// song is a tone that rises evenly, so that its height tells the time.
// Needs ffmpeg. Usage: node browsers/kinds.mjs <safari, iphone, iphone-18, firefox or webkit>

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startBrowser } from './driver.mjs';

const seconds = 240;
const places = [60, 150.5, 20.25, 200.125, 101.3];
const lowest = 400; // Hz
const rise = 40; // Hz a second
const kinds = { 'song.opus': 'audio/ogg', 'song.mp4': 'audio/mp4', 'song.webm': 'audio/webm', 'song.mp3': 'audio/mpeg' };
const asked = ['ogg', 'mp4', 'webm'].flatMap((kind) => ['opus', 'Opus'].map((name) => `audio/${kind}; codecs="${name}"`));

const folder = mkdtempSync(path.join(os.tmpdir(), 'kinds-'));
const getPlace = (name) => path.join(folder, name);

function makeSongs() {
	const run = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { cwd: folder, stdio: 'inherit' });
	// Quiet and simple for 40 seconds, and full of noise after them: what the file starts with says nothing of the rest.
	const tone = `0.3*sin(2*PI*(${lowest}*t+${rise / 2}*t*t))`;
	const side = (generator) => `${tone}+if(gt(t,40),0.12*(random(${generator})*2-1),0)`;
	run('-f', 'lavfi', '-i', `aevalsrc='${side(0)}|${side(1)}':s=48000:d=${seconds}`, '-c:a', 'pcm_s16le', 'song.wav');
	run('-i', 'song.wav', '-c:a', 'libopus', '-b:a', '256k', 'song.opus');
	run('-i', 'song.opus', '-c', 'copy', '-movflags', '+faststart', 'song.mp4');
	run('-i', 'song.opus', '-c', 'copy', 'song.webm');
	run('-i', 'song.wav', '-c:a', 'libmp3lame', '-b:a', '192k', 'song.mp3');
}

/** What the page does. It hears by the highest tone in what the player gives it. */
function inPage({ lowest, rise }) {
	const sound = document.querySelector('#sound');
	const wait = (time) => new Promise((done) => setTimeout(done, time));
	let context, listener;
	sound.src = location.search.slice(1);
	document.querySelector('#play').onclick = () => {
		context = new AudioContext();
		listener = context.createAnalyser();
		listener.fftSize = 16384;
		listener.smoothingTimeConstant = 0;
		context.createMediaElementSource(sound).connect(listener).connect(context.destination);
		context.resume();
		play();
	};
	const play = () => sound.play().catch((error) => (window.trouble = String(error)));
	window.playMuted = () => {
		sound.muted = true;
		play();
	};

	/** Where in the song the sound is that is heard now. Nothing, if none is. */
	function hear() {
		if (context?.state !== 'running') return undefined;
		const levels = new Float32Array(listener.frequencyBinCount);
		listener.getFloatFrequencyData(levels);
		const highest = levels.reduce((best, level, index) => (index > 5 && level > levels[best] ? index : best), 6);
		if (levels[highest] < -80) return undefined;
		const [before, at, after] = levels.subarray(highest - 1, highest + 2);
		const step = highest + (before - after) / (2 * (before - 2 * at + after));
		const width = listener.fftSize / context.sampleRate;
		return (step / width - lowest) / rise + width / 2;
	}

	/** How far from where the player says it is the sound is that is heard, once it goes on after a jump: until then the
	sound from before is still there, on some machines for more than a second. Nothing, if none is heard. */
	async function compare() {
		if (!context) return undefined;
		const found = [];
		for (let last, times = 0; found.length < 5 && times < 50; times += 1) {
			const at = hear();
			if (at - last > 0.05 && at - last < 0.3) found.push(at - sound.currentTime);
			last = at;
			await wait(100);
		}
		return found.sort((a, b) => a - b)[found.length >> 1];
	}

	window.jump = async (place) => {
		const began = performance.now();
		const arrived = new Promise((done) => sound.addEventListener('seeked', () => done(true), { once: true }));
		sound.currentTime = place;
		const isDone = await Promise.race([arrived, wait(6000)]);
		const took = Math.round(performance.now() - began);
		const says = sound.currentTime - place;
		// Safari goes on for a while with what it had ready for this page to hear.
		await wait(3000);
		const heard = await compare();
		const [from, now] = [sound.currentTime, performance.now()];
		await wait(500);
		const pace = (sound.currentTime - from) / ((performance.now() - now) / 1000);
		const words = [isDone ? `${took} ms` : 'not done', `says ${says.toFixed(3)}`];
		return [...words, `heard ${heard?.toFixed(3) ?? 'nothing'}`, `pace ${pace.toFixed(3)}`].join(', ');
	};
}

const page = `<!doctype html><meta name="viewport" content="width=device-width"><title>Kinds of files</title>
<button id="play" style="font-size: 3em">Play</button><audio id="sound" preload="metadata"></audio>
<script>(${inPage})(${JSON.stringify({ lowest, rise })})</script>`;

const server = createServer((request, response) => {
	const name = new URL(request.url, 'http://localhost').pathname.slice(1);
	if (!name) return response.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
	if (!kinds[name]) return response.writeHead(404).end();
	const bytes = readFileSync(getPlace(name));
	const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '') ?? [];
	const start = first ? Number(first) : last ? bytes.length - Number(last) : 0;
	const end = first && last ? Math.min(Number(last) + 1, bytes.length) : bytes.length;
	const isPart = first !== undefined;
	response.writeHead(isPart ? 206 : 200, {
		'Accept-Ranges': 'bytes',
		'Content-Length': end - start,
		'Content-Type': kinds[name],
		...(isPart && { 'Content-Range': `bytes ${start}-${end - 1}/${bytes.length}` }),
	});
	return response.end(bytes.subarray(start, end));
});

let browser;
try {
	makeSongs();
	await new Promise((done) => server.listen(0, done));
	browser = await startBrowser(process.argv[2]);
	const home = `http://localhost:${server.address().port}/`;
	console.log(`### ${browser.title}\n`);
	const ask = 'return arguments[0].map((type) => `${type}: ${new Audio().canPlayType(type) || "no"}`)';
	await browser.open(home);
	console.log(`${await browser.run('return navigator.userAgent')}\n`);
	console.log(`Says that it can play: ${(await browser.run(ask, asked)).join('; ')}.\n`);
	console.log(`The song has ${seconds} s. For each jump: how long it took, by how much the place that the player says is`);
	console.log('wrong, how far the sound that is heard is from there, and how fast the time goes on.\n');
	console.log(`| File | Says it has | ${places.map((place) => `To ${place} s`).join(' | ')} |`);
	console.log(`|---|---|${places.map(() => '---|').join('')}`);
	// A simulated iPhone plays nothing that can be heard, but it goes to a place all the same.
	const starts = { '': () => browser.click('#play'), ' without sound': () => browser.run('window.playMuted()') };
	const lines = Object.keys(kinds).flatMap((name) => Object.keys(starts).map((how) => ({ name, how })));
	const played = new Set();
	for (const { name, how } of lines) {
		if (played.has(name)) continue;
		try {
			await browser.open(`${home}?${name}`);
			await browser.waitFor("return document.querySelector('#sound').readyState > 0");
			await starts[how]();
			await browser.waitFor("return document.querySelector('#sound').currentTime > 0.3");
			played.add(name);
			const jumps = [];
			for (const place of places)
				jumps.push(await browser.runLater('window.jump(arguments[0]).then(arguments[1], arguments[1])', place));
			const length = await browser.run("return document.querySelector('#sound').duration");
			console.log(`| ${name}${how} | ${length} s | ${jumps.join(' | ')} |`);
		} catch (error) {
			const why = await browser.run('return window.trouble ?? document.querySelector("#sound").error?.message ?? ""');
			console.log(`| ${name}${how} | ${String(error)} ${why} |`);
		}
	}
} finally {
	await browser?.quit();
	server.close();
	server.closeAllConnections();
	rmSync(folder, { recursive: true });
}
