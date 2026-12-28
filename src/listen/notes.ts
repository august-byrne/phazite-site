// SPDX-License-Identifier: AGPL-3.0-or-later
// The notes on a listening page (ListeningPage.astro), and how they are written out as text to send. Here is what keeps
// a listener's own in their browser and nowhere else, as for the sample. Those on a song that came by a link are in
// shared-notes.ts.

import { describeBar, formatExactTime, getBarAt, type Song } from './song';

export interface Note {
	id: string;
	/** The moment it is about, in seconds from the song's start. */
	at: number;
	text: string;
	/** Who wrote it, if they said. */
	name: string;
	/** The version of the song it was written about, by its name. */
	version: string;
	/** When it was written, in milliseconds: notes at the same moment are in this order. */
	made: number;
	/** Whether another listener wrote it, who alone can change it. */
	isOthers?: boolean;
}

/** What keeps the notes on a song. */
export interface NoteKeeper {
	/** Called when what shows of them changed, but for what this page did itself. */
	onChange: () => void;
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

export class Notes implements NoteKeeper {
	onChange = () => {};
	readonly keptAs: string;
	readonly isLoaded = true;
	/** Whether the browser keeps them. If not, they are gone once the page closes. */
	private areKept = true;
	private notes: Note[] = [];
	/** What was changed here and the browser didn't keep, by the notes' IDs: a note, or nothing for a deleted one. */
	private readonly unkept = new Map<string, Note | undefined>();

	constructor(songID: string) {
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

	read() {
		const kept = readKept<unknown>(this.keptAs);
		const notes = Array.isArray(kept) ? kept.filter(isNote) : [];
		const others = notes.filter(({ id }) => !this.unkept.has(id));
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
		this.areKept = keep(this.keptAs, this.notes);
		if (this.areKept) this.unkept.clear();
	}
}

/** The notes as text to send: what song and version they are about, then a line for each, with its version if another. */
export function writeNotes(song: Pick<Song, 'title' | 'version' | 'bars' | 'sections'>, notes: readonly Note[]) {
	const names = new Set(notes.map((note) => note.name));
	const from = names.size === 1 && notes[0]?.name ? ` from ${notes[0].name}` : '';
	const lines = notes.map((note) => {
		const version = note.version === song.version.name ? '' : `, ${note.version}`;
		const who = !from && note.name ? `${note.name}: ` : '';
		return `${formatExactTime(note.at)} (${describeBar(song, getBarAt(song, note.at))}${version}): ${who}${note.text}`;
	});
	return [`${song.title}, ${song.version.name}: ${countNotes(notes.length)}${from}`, '', ...lines].join('\n');
}

/** Who wrote a note, if they said, and what version it is about, if another. */
export function describeWriter({ name, version }: Note, song: Pick<Song, 'version'>) {
	return [name, version === song.version.name ? '' : version].filter(Boolean).join(' · ');
}

export function countNotes(count: number) {
	return count === 1 ? '1 note' : `${count} notes`;
}

/** All of a note that shows: two with the same look alike. */
export function getLook({ id, at, text, name, version, isOthers = false }: Note) {
	return JSON.stringify([id, at, text, name, version, isOthers]);
}

/** Puts notes, or what is where they were, in the song's order. */
export function sort<T extends Pick<Note, 'at' | 'made'>>(notes: T[]) {
	return notes.sort((a, b) => a.at - b.at || a.made - b.made);
}

export function isNote(value: unknown): value is Note {
	const note = value as Note | null;
	return (
		typeof note?.id === 'string' &&
		Number.isFinite(note.at) &&
		note.at >= 0 &&
		typeof note.text === 'string' &&
		typeof note.name === 'string' &&
		typeof note.version === 'string' &&
		typeof note.made === 'number'
	);
}
