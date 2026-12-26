// SPDX-License-Identifier: AGPL-3.0-or-later
// The song on a listening page (src/pages/listen.astro), as its file says (house-groove.json, which
// scripts/listen-song.mjs makes), and where in it a moment and a bar are.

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
	title: string;
	/** The version of the song to hear: its name, and the day it was made, as 2026-12-26. */
	version: { name: string; date: string };
	/** How long its sound is. */
	seconds: number;
	/** Where each bar starts, in seconds, and, last, where the last one ends. */
	bars: number[];
	/** In the song's order; the first starts at bar 1. */
	sections: Section[];
	/** How loud the song is, from 0 to 255, the same number of slices for each bar: a byte each, in base64. */
	waveform: string;
}

export function countBars(song: Pick<Song, 'bars'>) {
	return song.bars.length - 1;
}

/** The bar a moment is in, from 1. What rings on after the last bar is still in it. */
export function getBarAt(song: Pick<Song, 'bars'>, seconds: number) {
	// A browser sent to a bar's start may go to a frame of the MP3 (26 ms) before it.
	const next = song.bars.findIndex((start) => start > seconds + 0.03);
	return next === -1 ? countBars(song) : Math.min(Math.max(next, 1), countBars(song));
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
