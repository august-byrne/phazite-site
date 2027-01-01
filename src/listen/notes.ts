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

/** What a note and a reply to one have in common. */
interface Words {
	id: string;
	text: string;
	/** Who wrote it, if they said. */
	name: string;
	/** When it was written, in milliseconds: notes at the same moment are in this order, and so are the replies to one. */
	made: number;
	/** Whether someone else wrote it, who alone can change it. */
	isOthers?: boolean;
}

export interface Note extends Words {
	place: Place;
	/** Where that is in the mix that plays, in seconds from its start: findMoment(). */
	at: number;
	/** The name of the stem that it is about, if that was on alone as it was written. */
	stem?: string;
	/** Whether the song's maker has ticked it off. */
	isDone?: boolean;
	/** The first one first. */
	replies?: readonly Reply[];
}

export interface Reply extends Words {
	/** Whether the song's maker wrote it. */
	isFromOwner?: boolean;
}

/** What keeps the notes on a song. */
export interface NoteKeeper {
	/** Called when what shows of them changed, but for what this page did itself. */
	onChange: () => void;
	/** Called when the song has other mixes than it had: one is new, say. */
	onSong: (song: Song) => void;
	/** Called with a reply that can't be sent, as the note it is to is gone, and what there was of that. */
	onLost: (note: Pick<Note, 'id' | 'place'>, reply: Reply) => void;
	/** Under which name the browser keeps something of them for every tab with the song: read() takes up what others did. */
	readonly keptAs: string;
	/** Whether it knows yet which there are. */
	readonly isLoaded: boolean;
	/** Whether notes can be replied to, as others see them. */
	readonly takesReplies: boolean;
	/** All of them, in the song's order. */
	getAll(): readonly Note[];
	find(id: string | undefined): Note | undefined;
	/** Adds a note, or writes a changed one over what it was. */
	put(note: Note): void;
	remove(id: string): void;
	/** Adds a reply to a note, or writes a changed one over what it was. */
	putReply(note: Pick<Note, 'id' | 'place'>, reply: Reply): void;
	removeReply(note: string, id: string): void;
	/** Has each be where it is in another mix, which plays from now on. */
	takeMix(mix: Mix): void;
	/** Finds out soon what became of the song and its notes elsewhere. */
	look(): void;
	read(): void;
	/** What to say of where they are, if anything, and whether to heed it. */
	describe(): { text: string; isWarning: boolean } | undefined;
}

/** Under which name the browser keeps the listener's own, for the next note. */
export const keptName = 'phazite-listener';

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
type Kept = Omit<Note, 'place' | 'replies'> & Pick<Place, 'version'>;

export class Notes implements NoteKeeper {
	onChange = () => {};
	onSong = () => {};
	onLost = () => {};
	readonly keptAs: string;
	readonly isLoaded = true;
	readonly takesReplies = false;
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

	putReply() {}

	removeReply() {}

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

/** An ID for a new note or reply. */
export function makeID() {
	return crypto.randomUUID?.() ?? `${Date.now()}-${String(Math.random()).slice(2)}`;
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
 * if another, and under it the replies. Whatever they say, nothing in them can be taken for a note or a reply of its own.
 */
export function writeNotes({ title }: Pick<Song, 'title'>, mix: Mix, notes: readonly Note[]) {
	const names = new Set(notes.map((note) => note.name));
	const from = names.size === 1 && notes[0]?.name ? ` from ${notes[0].name}` : '';
	const lines = notes.flatMap((note) => {
		const { at, name, stem, text, isDone, replies = [] } = note;
		const where = [describeBar(mix, getBarAt(mix, at)), stem, getOtherVersion(note, mix), isDone ? 'done' : ''];
		const who = !from && name ? `${name}: ` : '';
		return [
			`${formatExactTime(at)} (${where.filter(Boolean).join(', ')}): ${who}${indent(text)}`,
			...replies.map((reply) => `    ${describeReply(reply)}: ${indent(reply.text)}`),
		];
	});
	return [`${title}, ${mix.version.name}: ${countNotes(notes.length)}${from}`, '', ...lines].join('\n');
}

/** Whose a reply is, with the song's maker where no name can stand. */
function describeReply({ name, isFromOwner }: Reply) {
	if (isFromOwner) return name ? `Creator’s reply (${name})` : 'Creator’s reply';
	return name ? `Reply from ${name}` : 'Reply';
}

/** Has all lines of a text but the first stand further in than a reply does. */
function indent(text: string) {
	return text.replace(/\r\n|[\n\r\u2028\u2029]/g, `\n${' '.repeat(8)}`);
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
export function getLook({ id, at, stem = '', text, name, place, isDone = false, isOthers = false, replies = [] }: Note) {
	const { mix, version } = place;
	return JSON.stringify([id, at, stem, text, name, mix, version, isDone, isOthers, replies.map(getReplyLook)]);
}

function getReplyLook({ id, text, name, isOthers = false, isFromOwner = false }: Reply) {
	return JSON.stringify([id, text, name, isOthers, isFromOwner]);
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

/** Whether something that the browser kept has what a note or a reply says. */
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
