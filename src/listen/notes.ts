// SPDX-License-Identifier: AGPL-3.0-or-later
// A listener's notes on a song (src/pages/listen.astro): kept in their browser and nowhere else, and written out as the
// text they send.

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

export class Notes {
	/** Whether the browser keeps them. If not, they are gone once the page closes. */
	areKept = true;
	/** What the browser keeps them under. */
	readonly keptAs: string;
	private notes: Note[] = [];
	/** What was changed here and the browser didn't keep, by the notes' IDs: a note, or nothing for a deleted one. */
	private readonly unkept = new Map<string, Note | undefined>();

	constructor(songID: string) {
		this.keptAs = `phazite-notes-${songID}`;
		this.read();
	}

	/** All of them, in the song's order. */
	getAll(): readonly Note[] {
		return this.notes;
	}

	find(id: string | undefined) {
		return this.notes.find((note) => note.id === id);
	}

	/** Adds a note, or writes a changed one over what it was. */
	put(note: Note) {
		this.change(note.id, note);
	}

	remove(id: string) {
		this.change(id, undefined);
	}

	/** Reads them again, as another tab with the song may have changed them. */
	read() {
		const kept = readKept<unknown>(this.keptAs);
		const notes = Array.isArray(kept) ? kept.filter(isNote) : [];
		const others = notes.filter(({ id }) => !this.unkept.has(id));
		this.notes = sort([...others, ...[...this.unkept.values()].filter((note) => note !== undefined)]);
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

/** Puts notes, or what is where they were, in the song's order. */
export function sort<T extends Pick<Note, 'at' | 'made'>>(notes: T[]) {
	return notes.sort((a, b) => a.at - b.at || a.made - b.made);
}

function isNote(value: unknown): value is Note {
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
