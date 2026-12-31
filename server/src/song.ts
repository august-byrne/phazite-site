// SPDX-License-Identifier: AGPL-3.0-or-later
// What Phazite says of a mix it shares: what the listening page shows of it (Mix, src/listen/song.ts), its song's title,
// and the files that its sound and its stems are in.

import type { Colour, Mix, Stem } from '../../src/listen/song.ts';
import { toFields, toList, toNumber, toText, toWhole } from './check.ts';
import { limits } from './limits.ts';
import { Refusal } from './refusal.ts';

export type SharedSong = { title: string } & Omit<Mix, 'number' | 'sound' | 'stems'>;

/** The shortest that a bar may be, in seconds. */
const shortestBar = 0.0005;

/** A file with sound. */
export interface Sound {
	bytes: number;
	/** In hexadecimal digits. */
	sha256: string;
}

/** The stems of a mix, and the file with their sound, which has a track for each, in this order. */
export interface Stems {
	tracks: Stem[];
	sound: Sound;
}

const colours: Record<Colour, true> = {
	orange: true,
	skyBlue: true,
	bluishGreen: true,
	yellow: true,
	blue: true,
	vermilion: true,
	reddishPurple: true,
	gray: true,
};

export function readSong(value: unknown): SharedSong {
	const { title, version, seconds, bars, sections, waveform } = toFields(value, 'The body');
	const { name, date } = toFields(version, 'version');
	const length = toNumber(seconds, 'seconds', 0.5, limits.seconds);
	const starts = readBars(bars, length);
	return {
		title: toText(title, 'title', limits.title),
		version: { name: toText(name, 'version.name', limits.name), date: readDate(date) },
		seconds: length,
		bars: starts,
		sections: readSections(sections, starts.length - 1),
		waveform: readWaveform(waveform, starts.length - 1),
	};
}

export function readSound(value: unknown, what = 'sound'): Sound {
	const { bytes, sha256 } = toFields(value, what);
	if (typeof bytes === 'number' && bytes > limits.soundBytes)
		throw new Refusal('too_big', `${what} has more than ${limits.soundBytes} bytes.`);
	if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256))
		throw new Refusal('bad_request', `${what}.sha256 is not 64 hexadecimal digits, in small letters.`);
	return { bytes: toWhole(bytes, `${what}.bytes`, 1, limits.soundBytes), sha256 };
}

/** Reads the stems that come with a mix, if there are any. */
export function readStems(value: unknown): Stems | undefined {
	if (value === undefined) return undefined;
	const { tracks, sound } = toFields(value, 'stems');
	const stems = toList(tracks, 'stems.tracks', limits.stems, (item, what) => {
		const { name, colour } = toFields(item, what);
		return { name: toText(name, `${what}.name`, limits.name), colour: readColour(colour, `${what}.colour`) };
	});
	if (stems.length === 0) throw new Refusal('bad_request', 'stems.tracks has no stem.');
	// A note says by its name which one it is about.
	if (new Set(stems.map(({ name }) => name)).size < stems.length)
		throw new Refusal('bad_request', 'stems.tracks has two of the same name.');
	return { tracks: stems, sound: readSound(sound, 'stems.sound') };
}

/** Where the bars start and, last, where the last one ends: in order, and all of them in the sound. */
function readBars(value: unknown, seconds: number) {
	const bars = toList(value, 'bars', limits.bars + 1, (bar, what) => toNumber(bar, what, 0, seconds + 1));
	if (bars.length < 2) throw new Refusal('bad_request', 'bars has no bar.');
	if (bars.some((bar, index) => index > 0 && bar < (bars[index - 1] ?? 0) + shortestBar))
		throw new Refusal('bad_request', `bars are not in order, each at least ${shortestBar} seconds long.`);
	return bars;
}

function readSections(value: unknown, bars: number) {
	const sections = toList(value, 'sections', limits.sections, (item, what) => {
		const { name, bar, colour } = toFields(item, what);
		return {
			name: toText(name, `${what}.name`, limits.name),
			bar: toWhole(bar, `${what}.bar`, 1, bars),
			colour: readColour(colour, `${what}.colour`),
		};
	});
	if (sections.some(({ bar }, index) => index > 0 && bar <= (sections[index - 1]?.bar ?? 0)))
		throw new Refusal('bad_request', 'sections are not in order.');
	return sections;
}

function readColour(value: unknown, what: string) {
	if (typeof value !== 'string' || !Object.hasOwn(colours, value))
		throw new Refusal('bad_request', `${what} is not one of ${Object.keys(colours).join(', ')}.`);
	return value as Colour;
}

/** A day as 2026-12-26. */
function readDate(value: unknown) {
	const day = typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) ? new Date(value) : undefined;
	if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value)
		throw new Refusal('bad_request', 'version.date is not a day, as 2026-12-26.');
	return value as string;
}

/** The same number of slices for each bar, a byte each, in base64. */
function readWaveform(value: unknown, bars: number) {
	if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))
		throw new Refusal('bad_request', 'waveform is not base64.');
	const bytes = (value.length / 4) * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
	if (bytes > limits.waveformBytes) throw new Refusal('too_big', `waveform has more than ${limits.waveformBytes} bytes.`);
	const slices = bytes / bars;
	if (!Number.isInteger(slices) || slices < 1 || slices > limits.slicesPerBar)
		throw new Refusal('bad_request', `waveform has not 1 to ${limits.slicesPerBar} bytes for each bar, the same for all.`);
	return value;
}
