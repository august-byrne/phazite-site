// SPDX-License-Identifier: AGPL-3.0-or-later
// The song on a listening page (ListeningPage.astro), as the sample's file says (house-groove.json, which
// scripts/listen-song.mjs makes) or Phazite told the sharing server (server/src/song.ts), and where in it a moment and a
// bar are.

/** The colours the app gives a song's sections, by the words it saves. */
export type Colour =
	| 'orange'
	| 'skyBlue'
	| 'bluishGreen'
	| 'yellow'
	| 'blue'
	| 'vermilion'
	| 'reddishPurple'
	| 'gray';

/** A part of the song, from a bar to the next section's. */
export interface Section {
	name: string;
	bar: number;
	colour: Colour;
}

export interface Song {
	/** The listener's notes are kept under it. */
	id: string;
	/** Where everyone's notes are, for a song that came by a link: shared-notes.ts. */
	notes?: string;
	title: string;
	/** The version of the song to hear: its name, and the day it was made, as 2026-12-26. */
	version: { name: string; date: string };
	/** How long its sound is. */
	seconds: number;
	/** Where each bar starts, in seconds, and, last, where the last one ends. */
	bars: number[];
	/** In the song's order. Before the first there may be bars in none, and a song may have none at all. */
	sections: Section[];
	/** How loud the song is, from 0 to 255, the same number of slices for each bar: a byte each, in base64. */
	waveform: string;
}

export function countBars(song: Pick<Song, 'bars'>) {
	return song.bars.length - 1;
}

/** The nearest moment in the song that something can be heard from: at its very end nothing is left. */
export function clampTime(song: Pick<Song, 'seconds'>, seconds: number) {
	return Math.min(Math.max(seconds, 0), song.seconds - 0.1);
}

/** The bar a moment is in, from 1. What rings on after the last bar is still in it. */
export function getBarAt(song: Pick<Song, 'bars'>, seconds: number) {
	// By hundredths, so that a bar's start is in it as it is written too.
	const at = toHundredths(seconds);
	let bar = 1;
	// By halves: the map asks for a bar every few pixels, and a song may have a thousand.
	for (let end = countBars(song) + 1; end - bar > 1; ) {
		const middle = Math.floor((bar + end) / 2);
		if (toHundredths(song.bars[middle - 1] ?? 0) <= at) bar = middle;
		else end = middle;
	}
	return bar;
}

export function getSectionAt(song: Pick<Song, 'sections'>, bar: number) {
	return song.sections.findLast((section) => section.bar <= bar);
}

/** A place in the song in words: "Bar 17, Drop". */
export function describeBar(song: Pick<Song, 'sections'>, bar: number) {
	const section = getSectionAt(song, bar);
	return section ? `Bar ${bar}, ${section.name}` : `Bar ${bar}`;
}

/** A time as a player shows it: "1:02". */
export function formatTime(seconds: number) {
	const whole = Math.floor(seconds);
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** A time to a hundredth of a second, "1:02.34", rounded down as the shorter one is. */
export function formatExactTime(seconds: number) {
	const hundredths = toHundredths(seconds);
	return `${formatTime(hundredths / 100)}.${String(hundredths % 100).padStart(2, '0')}`;
}

function toHundredths(seconds: number) {
	return Math.floor(seconds * 100 + 1e-6);
}

/** Reads a time as someone may type it, as the app does: "83.5", "1:23.5", "1:02:03". Nothing for text that isn't one. */
export function parseTime(text: string) {
	const time = text.trim().replace(',', '.');
	if (!/^(\d+:){0,2}\d+(\.\d*)?$/.test(time)) return undefined;
	return time.split(':').reduce((seconds, part) => seconds * 60 + Number(part), 0);
}
