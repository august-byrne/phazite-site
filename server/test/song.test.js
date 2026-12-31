// SPDX-License-Identifier: AGPL-3.0-or-later
// What the server takes for a song, a sound, a note and a report.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { getBarPlace, getTimeAt } from '../../src/listen/song.ts';
import { limits } from '../src/limits.ts';
import { readNote, readReport } from '../src/note.ts';
import { readSong, readSound, readStems } from '../src/song.ts';

const song = {
	title: 'House Groove',
	version: { name: 'First mix', date: '2026-12-26' },
	seconds: 8,
	bars: [0, 2, 4, 6, 8],
	sections: [
		{ name: 'Intro', bar: 1, colour: 'orange' },
		{ name: 'Verse', bar: 3, colour: 'blue' },
	],
	waveform: Buffer.from(Array.from({ length: 128 }, (_, index) => index)).toString('base64'),
};
const sound = { bytes: 1000, sha256: 'a1'.repeat(32) };
const makeWaveform = (bytes) => Buffer.alloc(bytes, 9).toString('base64');

/** Checks that a value is refused for this reason. */
const refuse = (read, value, reason) => assert.throws(() => read(value), { reason });

describe('a song', () => {
	test('is taken as it is', () => assert.deepEqual(readSong({ ...song, sound }), song));

	test('needs no sections', () => assert.deepEqual(readSong({ ...song, sections: [] }).sections, []));

	test('has only what the page knows', () => {
		const more = {
			...song,
			id: 'mine',
			link: { notes: 'https://elsewhere.example/' },
			version: { ...song.version, file: 'C:/x' },
			sections: song.sections.map((section) => ({ ...section, id: 5 })),
		};
		assert.deepEqual(readSong(more), song);
	});

	test('has names on one line, which read as they are written', () => {
		assert.equal(readSong({ ...song, title: '  My\nsong\0\t \u2028' }).title, 'My song');
		assert.equal(readSong({ ...song, title: 'Lone \ud800 half' }).title, 'Lone \ufffd half');
		assert.equal(readSong({ ...song, title: '\u202egnos\u202c \u2066My\u2069' }).title, 'gnos My');
		for (const title of ['שיר', 'A\u0308', 'अनुच्छेद', '👩🏽‍🎤', '\u200f(שיר)\u200f', '\uf8ff'])
			assert.equal(readSong({ ...song, title }).title, title);
	});

	const refused = {
		'no object': [undefined, null, 5, 'song', [song]].map((value) => [value, 'bad_request']),
		title: [
			[undefined, 'bad_request'],
			[5, 'bad_request'],
			['', 'bad_request'],
			[' \n\0', 'bad_request'],
			// Nothing of these shows: spaces of no width, blank letters, and an accent without its letter.
			...['\u200b', '\u2060\u200d', '\ufe0f', '\u3164 \u115f', '\u2800', '\u0301', '\u{e0041}'].map((title) => {
				return [title, 'bad_request'];
			}),
			['x'.repeat(limits.title + 1), 'too_big'],
		],
		version: [
			[undefined, 'bad_request'],
			[{ ...song.version, name: '' }, 'bad_request'],
			[{ ...song.version, name: 'x'.repeat(limits.name + 1) }, 'too_big'],
			[{ ...song.version, date: '2026-02-30' }, 'bad_request'],
			[{ ...song.version, date: '26 December' }, 'bad_request'],
			[{ ...song.version, date: 1798243200000 }, 'bad_request'],
			[{ ...song.version, date: '2026-13-01' }, 'bad_request'],
		],
		seconds: [NaN, Infinity, -1, 0, '8', null, limits.seconds + 1].map((value) => [value, 'bad_request']),
		bars: [
			[undefined, 'bad_request'],
			[[], 'bad_request'],
			[[0], 'bad_request'],
			[[0, 2, 2, 6, 8], 'bad_request'],
			[[0, 4, 2, 6, 8], 'bad_request'],
			[[-1, 2, 4, 6, 8], 'bad_request'],
			[[0, 2, 4, 6, 9.5], 'bad_request'],
			[[0, 2, NaN, 6, 8], 'bad_request'],
			[[0, 2, '4', 6, 8], 'bad_request'],
			[Array.from({ length: limits.bars + 2 }, (_, bar) => bar / 10_000), 'too_big'],
		],
		sections: [
			[undefined, 'bad_request'],
			[[{ name: 'Intro', bar: 0, colour: 'orange' }], 'bad_request'],
			[[{ name: 'Intro', bar: 5, colour: 'orange' }], 'bad_request'],
			[[{ name: 'Intro', bar: 1.5, colour: 'orange' }], 'bad_request'],
			[[{ name: 'Intro', bar: 1, colour: 'red' }], 'bad_request'],
			[[{ name: 'Intro', bar: 1, colour: 'toString' }], 'bad_request'],
			[[{ name: '', bar: 1, colour: 'orange' }], 'bad_request'],
			[song.sections.toReversed(), 'bad_request'],
			[[song.sections[0], song.sections[0]], 'bad_request'],
			[Array(limits.sections + 1).fill(song.sections[0]), 'too_big'],
		],
		waveform: [
			[undefined, 'bad_request'],
			['', 'bad_request'],
			['not base64!', 'bad_request'],
			['AAA', 'bad_request'],
			['"></script><script>', 'bad_request'],
			[makeWaveform(127), 'bad_request'],
			[makeWaveform(4 * (limits.slicesPerBar + 1)), 'bad_request'],
			[makeWaveform(limits.waveformBytes + 1), 'too_big'],
		],
	};
	for (const [what, cases] of Object.entries(refused))
		test(`is refused for a wrong ${what}`, () => {
			for (const [value, reason] of cases)
				refuse(readSong, what === 'no object' ? value : { ...song, [what]: value }, reason);
		});
});

test('a moment is at the same place in every mix, by its bar', () => {
	// The first bar starts late, and the third is a longer one.
	const [slow, fast] = [{ bars: [1, 3, 5, 9] }, { bars: [0, 1, 2, 4] }];
	const places = [
		[1, 1, 0],
		[2, 1.5, 0.5],
		[3, 2, 1],
		[7, 3.5, 3],
		// In front of the first bar, and what rings on after the last.
		[0, 0.5, -0.5],
		[9, 4, 4],
		[11, 4.5, 5],
	];
	for (const [at, place, other] of places) {
		assert.equal(getBarPlace(slow, at), place);
		assert.equal(getTimeAt(slow, place), at);
		assert.equal(getTimeAt(fast, place), other);
		assert.equal(getBarPlace(fast, other), place);
	}

	// A bar's start is in it as it is written too: to a hundredth, rounded down.
	const bars = Array.from({ length: 9 }, (_, bar) => (bar * 240) / 124);
	for (let bar = 1; bar <= 8; ++bar) {
		const start = bars[bar - 1];
		assert.equal(getBarPlace({ bars }, start), bar);
		assert.equal(getBarPlace({ bars }, Math.floor(start * 100) / 100), bar);
		assert.ok(Math.abs(getTimeAt({ bars }, bar) - start) < 1e-9);
	}
	// A song of one bar has places too.
	assert.equal(getBarPlace({ bars: [0, 2] }, 1), 1.5);
	assert.equal(getTimeAt({ bars: [0, 2] }, 2.5), 3);
});

test('a sound has a size and a checksum', () => {
	assert.deepEqual(readSound({ ...sound, name: 'x' }), sound);
	assert.deepEqual(readSound({ ...sound, bytes: limits.soundBytes }).bytes, limits.soundBytes);
	refuse(readSound, { ...sound, bytes: limits.soundBytes + 1 }, 'too_big');
	for (const bytes of [0, -5, 1.5, '1000', NaN, undefined]) refuse(readSound, { ...sound, bytes }, 'bad_request');
	for (const sha256 of ['a1', 'A1'.repeat(32), 'g1'.repeat(32), 5, undefined])
		refuse(readSound, { ...sound, sha256 }, 'bad_request');
	for (const value of [undefined, null, 'x']) refuse(readSound, value, 'bad_request');
});

describe('the stems of a mix', () => {
	const tracks = [
		{ name: 'Drums', colour: 'orange' },
		{ name: 'Bass', colour: 'gray' },
	];
	const make = (count, change = () => ({})) =>
		Array.from({ length: count }, (_, index) => ({ name: `Stem ${index}`, colour: 'blue', ...change(index) }));

	test('are taken as they are, or are none', () => {
		assert.deepEqual(readStems({ tracks, sound }), { tracks, sound });
		assert.equal(readStems(undefined), undefined);
		assert.equal(readStems({ tracks: make(limits.stems), sound }).tracks.length, limits.stems);
	});

	test('have only what the page knows, and names on one line', () => {
		const more = [{ ...tracks[0], id: 5 }, { ...tracks[1], name: ' Bass\n1\u202e ' }];
		assert.deepEqual(readStems({ tracks: more, sound: { ...sound, place: 'x' }, bars: [] }), {
			tracks: [tracks[0], { name: 'Bass 1', colour: 'gray' }],
			sound,
		});
	});

	for (const [index, [value, reason]] of [
		[null, 'bad_request'],
		[[tracks], 'bad_request'],
		[{ sound }, 'bad_request'],
		[{ tracks: {}, sound }, 'bad_request'],
		[{ tracks: [], sound }, 'bad_request'],
		[{ tracks: ['Drums'], sound }, 'bad_request'],
		[{ tracks: [{ name: 'Drums' }], sound }, 'bad_request'],
		[{ tracks: [{ name: '', colour: 'blue' }], sound }, 'bad_request'],
		[{ tracks: [{ name: 'Drums', colour: 'teal' }], sound }, 'bad_request'],
		[{ tracks: [{ name: 'Drums', colour: 'toString' }], sound }, 'bad_request'],
		[{ tracks: [{ name: 'x'.repeat(limits.name + 1), colour: 'blue' }], sound }, 'too_big'],
		// A note says by its name which one it is about.
		[{ tracks: make(2, () => ({ name: 'Drums' })), sound }, 'bad_request'],
		[{ tracks: make(2, (index) => ({ name: index ? 'Drums' : ' Drums\n' })), sound }, 'bad_request'],
		[{ tracks: make(limits.stems + 1), sound }, 'too_big'],
		[{ tracks }, 'bad_request'],
		[{ tracks, sound: { ...sound, sha256: 'none' } }, 'bad_request'],
		[{ tracks, sound: { ...sound, bytes: 0 } }, 'bad_request'],
		[{ tracks, sound: { ...sound, bytes: limits.soundBytes + 1 } }, 'too_big'],
	].entries())
		test(`are refused if they aren’t some (${index})`, () => refuse(readStems, value, reason));
});

test('a note has a time, a text and, if its writer likes, a name', () => {
	const note = { at: 12.3456, text: 'More bass\nhere', name: 'Ann' };
	assert.deepEqual(readNote({ ...note, isMine: true }), note);
	assert.equal(readNote({ at: 0, text: 'x' }).name, '');
	assert.equal(readNote({ at: 0, text: ' a\r\nb\rc\0\u0007\t ' }).text, 'a\nb\nc');
	assert.equal(readNote({ at: 0, text: 'x', name: 'Ann\nAnn' }).name, 'Ann Ann');
	assert.equal(readNote({ at: 0, text: 'x', name: '\u200b' }).name, '');
	for (const at of [-1, NaN, '1', undefined, limits.seconds + 1]) refuse(readNote, { ...note, at }, 'bad_request');
	for (const text of ['', ' \n ', '\u200b\n\u3164', 5, undefined]) refuse(readNote, { ...note, text }, 'bad_request');
	refuse(readNote, { ...note, text: 'x'.repeat(limits.noteText + 1) }, 'too_big');
	refuse(readNote, { ...note, name: 'x'.repeat(limits.noteName + 1) }, 'too_big');
	refuse(readNote, { ...note, name: 5 }, 'bad_request');
});

test('a report has a text', () => {
	assert.deepEqual(readReport({ text: 'It is my song', more: 1 }), { reason: '', text: 'It is my song', from: '' });
	refuse(readReport, { reason: 'copyright' }, 'bad_request');
	refuse(readReport, { text: 'x'.repeat(limits.reportText + 1) }, 'too_big');
	refuse(readReport, { text: 'x', from: 'x'.repeat(limits.reportFrom + 1) }, 'too_big');
});
