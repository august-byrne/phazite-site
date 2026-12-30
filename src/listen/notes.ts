// SPDX-License-Identifier: AGPL-3.0-or-later
// The notes on a listening page (ListeningPage.astro), and how they are written out as text to send. Here is what keeps
// a listener's own in their browser and nowhere else, as for the sample. Those on a song that came by a link are in
// shared-notes.ts.

import { clampTime, describeBar, formatExactTime, getBarAt, getBarPlace, getTimeAt, type Mix, type Song } from './song';

/** What a note was written about: a moment of a mix. */
export interface Place {
	/** Which mix, by its number, and its version's name, which stays with the note once the mix is gone. */
	mix: number;
	version: string;
	/** The moment, in seconds from that mix's start, and where that is in bars. */
	at: number;
	bar: number;
}

export interface Note {
	id: string;
	place: Place;
	/** Where that is in the mix that plays, in seconds from its start: findMoment(). */
	at: number;
	text: string;
	/** Who wrote it, if they said. */
	name: string;
	/** When it was written, in milliseconds: notes at the same moment are in this order. */
	made: number;
	/** Whether the song's maker has ticked it off. */
	isDone?: boolean;
	/** Whether another listener wrote it, who alone can change it. */
	isOthers?: boolean;
}

/** What keeps the notes on a song. */
export interface NoteKeeper {
	/** Called when what shows of them changed, but for what this page did itself. */
	onChange: () => void;
	/** Called when the song has other mixes than it had: one is new, say. */
	onSong: (song: Song) => void;
	/** Under which name the browser keeps something of them for every tab with the song: read() takes up what others did. */
	readonly keptAs: string;
	/** Whether it knows yet which there are. */
	readonly isLoaded: boolean;
	/** All of them, in the song's order. */
	getAll(): readonly Note[];
	find(id: string | undefined): Note | undefined;
	/** Adds a note, or writes a changed one over what it was. */
	put(note: Note): void;
	remove(id: string): void;
	/** Has each be where it is in another mix, which plays from now on. */
	takeMix(mix: Mix): void;
	/** Finds out soon what became of the song and its notes elsewhere. */
	look(): void;
	read(): void;
	/** What to say of where they are, if anything, and whether to heed it. */
	describe(): { text: string; isWarning: boolean } | undefined;
}

/** What the browser keeps under a name, or undefined where it keeps nothing. */
export function readKept<T>(name: string): T | undefined {
	try {
		return (JSON.parse(localStorage.getItem(name) ?? 'null') as T | null) ?? undefined;
	} catch {
		return undefined;
	}
}

/** Keeps a value under a name, or, for undefined, takes what is there away. Says whether the browser did. */
export function keep(name: string, value: unknown) {
	try {
		if (value === undefined) localStorage.removeItem(name);
		else localStorage.setItem(name, JSON.stringify(value));
		return true;
	} catch {
		return false;
	}
}

/** A listener's own note as their browser keeps it: with the version it is about, by its name, of a song with one mix. */
type Kept = Omit<Note, 'place'> & Pick<Place, 'version'>;

export class Notes implements NoteKeeper {
	onChange = () => {};
	onSong = () => {};
	readonly keptAs: string;
	readonly isLoaded = true;
	/** Whether the browser keeps them. If not, they are gone once the page closes. */
	private areKept = true;
	private notes: Note[] = [];
	/** What was changed here and the browser didn't keep, by the notes' IDs: a note, or nothing for a deleted one. */
	private readonly unkept = new Map<string, Note | undefined>();

	constructor(
		songID: string,
		/** The song's only one. */
		private readonly mix: Mix
	) {
		this.keptAs = `phazite-notes-${songID}`;
		this.read();
	}

	getAll() {
		return this.notes;
	}

	find(id: string | undefined) {
		return this.notes.find((note) => note.id === id);
	}

	put(note: Note) {
		this.change(note.id, note);
	}

	remove(id: string) {
		this.change(id, undefined);
	}

	takeMix() {}

	look() {}

	read() {
		const kept = readKept<unknown>(this.keptAs);
		const notes = Array.isArray(kept) ? kept.filter(isKept) : [];
		const others = notes.filter(({ id }) => !this.unkept.has(id)).map((note) => this.takeUp(note));
		this.notes = sort([...others, ...[...this.unkept.values()].filter((note) => note !== undefined)]);
	}

	describe() {
		if (this.notes.length === 0) return undefined;
		const where = this.areKept ? 'only in this browser' : 'gone once this page closes';
		return { text: `Your notes are ${where}. Copy them to send them.`, isWarning: !this.areKept };
	}

	private change(id: string, note: Note | undefined) {
		this.unkept.set(id, note);
		this.read();
		const kept = this.notes.map(({ place, ...note }): Kept => ({ ...note, version: place.version }));
		this.areKept = keep(this.keptAs, kept);
		if (this.areKept) this.unkept.clear();
	}

	private takeUp({ version, ...note }: Kept): Note {
		const place = makePlace(this.mix, note.at);
		// It may be about a mix that this one has taken the place of.
		return { ...note, place: version === place.version ? place : { ...place, mix: 0, version } };
	}
}

/** What a note is about that is written at a moment of a mix. */
export function makePlace(mix: Mix, at: number): Place {
	return { mix: mix.number, version: mix.version.name, at, bar: getBarPlace(mix, at) };
}

/** Where a mix has what a note is about, in seconds: another than its own at the same bar, or at its end. */
export function findMoment(mix: Mix, { mix: number, at, bar }: Place) {
	return number === mix.number ? at : clampTime(mix, getTimeAt(mix, bar));
}

/**
 * The notes as text to send: what song and mix they are at the times of, then a line for each, with the version it is about,
 * if another.
 */
export function writeNotes({ title }: Pick<Song, 'title'>, mix: Mix, notes: readonly Note[]) {
	const names = new Set(notes.map((note) => note.name));
	const from = names.size === 1 && notes[0]?.name ? ` from ${notes[0].name}` : '';
	const lines = notes.map((note) => {
		const { at, name, text, isDone } = note;
		const where = [describeBar(mix, getBarAt(mix, at)), getOtherVersion(note, mix), isDone ? 'done' : ''];
		const who = !from && name ? `${name}: ` : '';
		return `${formatExactTime(at)} (${where.filter(Boolean).join(', ')}): ${who}${text}`;
	});
	return [`${title}, ${mix.version.name}: ${countNotes(notes.length)}${from}`, '', ...lines].join('\n');
}

/** Who wrote a note, if they said, and what version it is about, if another than the one that plays. */
export function describeWriter(note: Note, mix: Mix) {
	return [note.name, getOtherVersion(note, mix)].filter(Boolean).join(' · ');
}

function getOtherVersion({ place }: Note, mix: Mix) {
	return place.mix === mix.number ? '' : place.version;
}

export function countNotes(count: number) {
	return count === 1 ? '1 note' : `${count} notes`;
}

/** All of a note that shows while a mix plays: two with the same look alike. */
export function getLook({ id, at, text, name, place, isDone = false, isOthers = false }: Note) {
	return JSON.stringify([id, at, text, name, place.mix, place.version, isDone, isOthers]);
}

/** Puts notes, or what is where they were, in the song's order, also those at bars that the mix ends before. */
export function sort<T extends Pick<Note, 'at' | 'place' | 'made'>>(notes: T[]) {
	return notes.sort((a, b) => compare(a.at, b.at) || compare(a.place.bar, b.place.bar) || a.made - b.made);
}

/** Which of two places in a song is first. The same bar's in two mixes may differ by a rounding error. */
function compare(a: number, b: number) {
	return Math.round(a * 1000) - Math.round(b * 1000);
}

function isKept(value: unknown): value is Kept {
	const note = value as Kept | null;
	return hasWords(note) && isMoment(note?.at) && typeof note?.version === 'string';
}

/** Whether something that the browser kept has what a note says. */
export function hasWords(value: unknown) {
	const note = value as Note | null | undefined;
	return (
		typeof note?.id === 'string' &&
		typeof note.text === 'string' &&
		typeof note.name === 'string' &&
		typeof note.made === 'number'
	);
}

/** Whether something that the browser kept is what a note is about. */
export function isPlace(value: unknown): value is Place {
	const place = value as Place | null | undefined;
	return (
		Number.isInteger(place?.mix) &&
		typeof place?.version === 'string' &&
		isMoment(place.at) &&
		Number.isFinite(place.bar)
	);
}

function isMoment(value: unknown) {
	return Number.isFinite(value) && Number(value) >= 0;
}
