// SPDX-License-Identifier: AGPL-3.0-or-later
// The song on a listening page (ListeningPage.astro) and its mixes, as the sample's file says (house-groove.json, which
// scripts/listen-song.mjs makes) or Phazite told the sharing server (server/src/song.ts), and where in a mix a moment and
// a bar are.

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

/** A part of a mix by itself, such as its drums, which a listener switches on and off. */
export interface Stem {
	name: string;
	colour: Colour;
}

export interface Song {
	/** The listener's notes are kept under it. */
	id: string;
	/** Where the sharing server has it, if it came by a link: everyone's notes (shared-notes.ts), and mixes that are new. */
	address?: string;
	/** When its link ends then, in milliseconds. */
	ends?: number;
	title: string;
	/** All that can be heard, the newest first. */
	mixes: [Mix, ...Mix[]];
}

/** One mix of a song: its sound, and what is shown of it. */
export interface Mix {
	/** Which it is of the song's, from 1, in the order they came. */
	number: number;
	/** Where its sound is. */
	sound: string;
	/** Its stems, if it came with them, and where their sound is: all in one file, each in a track of its own, in this
	order. */
	stems?: { tracks: Stem[]; sound: string };
	/** Its name, and the day it was made, as 2026-12-26. */
	version: { name: string; date: string };
	/** How long its sound is. */
	seconds: number;
	/** Where each bar starts, in seconds, and, last, where the last one ends. */
	bars: number[];
	/** In the song's order. Before the first there may be bars in none, and a song may have none at all. */
	sections: Section[];
	/** How loud it is, from 0 to 255, the same number of slices for each bar: a byte each, in base64. */
	waveform: string;
}

const days = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

/** A day as the page says it, "Dec 26, 2026", the same everywhere on earth. */
export function formatDay(day: string | number) {
	return days.format(new Date(day));
}

export function countBars(mix: Pick<Mix, 'bars'>) {
	return mix.bars.length - 1;
}

/** The nearest moment in a mix that something can be heard from: at its very end nothing is left. */
export function clampTime(mix: Pick<Mix, 'seconds'>, seconds: number) {
	return Math.min(Math.max(seconds, 0), mix.seconds - 0.1);
}

/** The bar a moment is in, from 1. What rings on after the last bar is still in it. */
export function getBarAt(mix: Pick<Mix, 'bars'>, seconds: number) {
	// By hundredths, so that a bar's start is in it as it is written too.
	const at = toHundredths(seconds);
	let bar = 1;
	// By halves: the map asks for a bar every few pixels, and a song may have a thousand.
	for (let end = countBars(mix) + 1; end - bar > 1; ) {
		const middle = Math.floor((bar + end) / 2);
		if (toHundredths(mix.bars[middle - 1] ?? 0) <= at) bar = middle;
		else end = middle;
	}
	return bar;
}

/** Where a moment is in bars, which is the same place in every mix, however fast it is: 2.5 is halfway through the second.
In front of the first bar, and in what rings on after the last, it goes on in bars as long as that one. */
export function getBarPlace(mix: Pick<Mix, 'bars'>, seconds: number) {
	const bar = getBarAt(mix, seconds);
	const { start, length } = measureBar(mix, bar);
	// A bar's start as it is written may be a little before it.
	const isAtStart = seconds < start && toHundredths(seconds) >= toHundredths(start);
	return isAtStart ? bar : bar + (seconds - start) / length;
}

/** The moment in a mix that is at such a place, in seconds. */
export function getTimeAt(mix: Pick<Mix, 'bars'>, place: number) {
	const bar = Math.min(Math.max(Math.floor(place), 1), countBars(mix));
	const { start, length } = measureBar(mix, bar);
	return start + (place - bar) * length;
}

function measureBar({ bars }: Pick<Mix, 'bars'>, bar: number) {
	const start = bars[bar - 1] ?? 0;
	return { start, length: (bars[bar] ?? start + 1) - start };
}

export function getSectionAt(mix: Pick<Mix, 'sections'>, bar: number) {
	return mix.sections.findLast((section) => section.bar <= bar);
}

/** A place in a mix in words: "Bar 17, Drop". */
export function describeBar(mix: Pick<Mix, 'sections'>, bar: number) {
	const section = getSectionAt(mix, bar);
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
