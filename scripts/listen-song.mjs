// SPDX-License-Identifier: AGPL-3.0-or-later
// Makes the listening page's song (src/listen/, src/pages/listen.astro) from a mix that Phazite exported: the MP3 the page
// plays, and the waveform it draws, which goes into the song's file (src/listen/song.ts says what that holds).
//
//   node scripts/listen-song.mjs <mix.wav>
//
// It needs ffmpeg. The song's own facts are below. A test of Phazite's writes the mix of an example song: README.md, "The
// listening page".

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/listen');
const mix = process.argv[2];
if (!mix) fail('name the mix: node scripts/listen-song.mjs <mix.wav>');

// House Groove as Phazite makes it (its src/model/project/ExampleSongs.cpp: makeHouseGroove()): 124 BPM in 4/4, with these
// sections, each in the colour the app gives its role.
const beatsPerMinute = 124;
const beatsPerBar = 4;
const sections = [
	{ name: 'Intro', bars: 8, colour: 'gray' },
	{ name: 'Build-up', bars: 8, colour: 'yellow' },
	{ name: 'Drop', bars: 16, colour: 'vermilion' },
	{ name: 'Breakdown', bars: 8, colour: 'reddishPurple' },
	{ name: 'Drop 2', bars: 16, colour: 'vermilion' },
	{ name: 'Outro', bars: 8, colour: 'gray' },
];
const numBars = sections.reduce((sum, section) => sum + section.bars, 0);
const bars = Array.from({ length: numBars + 1 }, (_, bar) => round((bar * beatsPerBar * 60) / beatsPerMinute));

// The waveform: how loud each slice of each bar is, as a share of the loudest one's level.
const slicesPerBar = 32;
const rate = 44100;
const sound = new Float32Array(
	new Uint8Array(run(['-i', mix, '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'])).buffer
);
const levels = [];
for (let bar = 0; bar < numBars; ++bar) {
	for (let slice = 0; slice < slicesPerBar; ++slice) {
		const at = (part) => Math.round((bars[bar] + ((bars[bar + 1] - bars[bar]) * part) / slicesPerBar) * rate);
		const samples = sound.subarray(at(slice), at(slice + 1));
		levels.push(Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length));
	}
}
const loudest = levels.reduce((most, level) => Math.max(most, level));
const waveform = Buffer.from(levels.map((level) => Math.round((255 * level) / loudest))).toString('base64');

// A constant bit rate, so that every browser finds a place in the file exactly: with a variable one it is a guess.
run(['-y', '-i', mix, '-c:a', 'libmp3lame', '-b:a', '192k', '-map_metadata', '-1', path.join(folder, 'house-groove.mp3')]);

let bar = 1;
const song = {
	id: 'house-groove',
	title: 'House Groove',
	version: { name: 'First mix', date: '2026-12-26' },
	seconds: round(sound.length / rate),
	bars,
	sections: sections.map((section) => {
		const start = bar;
		bar += section.bars;
		return { name: section.name, bar: start, colour: section.colour };
	}),
	waveform,
};
writeFileSync(path.join(folder, 'house-groove.json'), JSON.stringify(song, null, '\t') + '\n');
console.log(`listen-song: ${song.title}, ${numBars} bars, ${song.seconds} s.`);

function run(args) {
	const { status, stdout, stderr, error } = spawnSync('ffmpeg', ['-v', 'error', ...args], { maxBuffer: 2 ** 30 });
	if (status !== 0) fail(`ffmpeg: ${error?.message ?? stderr}`);
	return stdout;
}

function round(seconds) {
	return Math.round(seconds * 10000) / 10000;
}

function fail(message) {
	console.error(`listen-song: ${message}`);
	process.exit(1);
}
