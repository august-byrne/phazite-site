// SPDX-License-Identifier: AGPL-3.0-or-later
// One link: the song on it and the listeners' notes, in a small database of its own. It ends by itself, on its day, and
// then nothing is left of it. The sound is a file in the bucket.

import { retryable } from 'cloudflare:durable-objects';
import { DurableObject } from 'cloudflare:workers';
import { limits } from './limits.ts';
import type { SentNote } from './note.ts';
import type { Reason } from './refusal.ts';
import type { SharedSong, Sound } from './song.ts';
import { hasTables, prepareTables } from './tables.ts';

/** What a link begins with. Its owner is who has the key with this SHA-256. */
export interface NewLink {
	id: string;
	owner: string;
	song: SharedSong;
	sound: Sound;
	made: number;
	ends: number;
}

/** A sound, and the name its file has in the bucket. */
export interface StoredSound extends Sound {
	place: string;
}

/** A link's song as the page shows it, but for its larger part, which is written out as JSON already. */
export interface ShownSong extends Pick<SharedSong, 'title' | 'version' | 'seconds'> {
	ends: number;
	rest: string;
}

export interface Note extends SentNote {
	id: string;
	/** When it was written, in milliseconds. */
	made: number;
	/** Whether whoever asks wrote it. */
	isMine: boolean;
}

type Row = {
	id: string;
	owner: string;
	title: string;
	version: string;
	date: string;
	seconds: number;
	bytes: number;
	sha256: string;
	place: string;
	made: number;
	ends: number;
	/** When all of its sound was here. */
	ready: number | null;
	/** When it was taken down, if something of it is still to go. */
	over: number | null;
	/** How often its notes changed. */
	changes: number;
};
/** All of that. The larger part of the song only its page needs. */
const facts = 'id, owner, title, version, date, seconds, bytes, sha256, place, made, ends, ready, over, changes';

type NoteRow = SentNote & { id: string; writer: string; made: number };

const steps = [
	`CREATE TABLE link (
		one INTEGER PRIMARY KEY CHECK (one = 1),
		id TEXT NOT NULL,
		owner TEXT NOT NULL,
		title TEXT NOT NULL,
		version TEXT NOT NULL,
		date TEXT NOT NULL,
		seconds REAL NOT NULL,
		bytes INTEGER NOT NULL,
		sha256 TEXT NOT NULL,
		place TEXT NOT NULL,
		made INTEGER NOT NULL,
		ends INTEGER NOT NULL,
		ready INTEGER,
		over INTEGER,
		changes INTEGER NOT NULL DEFAULT 0,
		-- The last, as what stands behind something so large is slower to reach.
		rest TEXT NOT NULL
	);
	CREATE TABLE notes (
		id TEXT PRIMARY KEY,
		writer TEXT NOT NULL,
		at REAL NOT NULL,
		text TEXT NOT NULL,
		name TEXT NOT NULL,
		made INTEGER NOT NULL
	) WITHOUT ROWID;`,
];

const tenMinutes = 10 * 60_000;
const hour = 60 * 60_000;

export class Link extends DurableObject<Env> {
	/** Its notes, once they were read. */
	private kept: Map<string, NoteRow> | undefined;
	/** While it is asked for a place at the desk. */
	private booking: Promise<Reason | undefined> | undefined;

	static {
		// Asked twice, each does what it does once.
		const { begin, beginSound, finishSound, getState, getSound, getSong, getNotes, putNote, removeNote, end } =
			this.prototype;
		retryable(begin, beginSound, finishSound, getState, getSound, getSong, getNotes, putNote, removeNote, end);
	}

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		// One that was never made, or is gone, has no tables, and gets none: whoever tries addresses leaves nothing behind.
		if (hasTables(ctx.storage)) prepareTables(ctx.storage, steps);
	}

	/** Begins the link, if the desk has a place for it. Its sound has until then to arrive. The link is there before its
	place is taken: whatever breaks off in between, its end gives the place back. */
	async begin(link: NewLink, place: string, until: number, address: string, most: number) {
		// Asked twice at once, it says the same to both: one that is refused would undo the other.
		this.booking ??= this.takePlace(link, place, until, address, most);
		try {
			return await this.booking;
		} finally {
			this.booking = undefined;
		}
	}

	private async takePlace(link: NewLink, place: string, until: number, address: string, most: number) {
		const { id, owner, song, sound, made, ends } = link;
		const { title, version, seconds, ...rest } = song;
		prepareTables(this.ctx.storage, steps);
		this.sql.exec(
			`INSERT OR REPLACE INTO link
			(one, id, owner, title, version, date, seconds, bytes, sha256, place, made, ends, rest)
			VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			...[id, owner, title, version.name, version.date, seconds, sound.bytes, sound.sha256, place, made, ends],
			JSON.stringify(rest)
		);
		await this.ctx.storage.setAlarm(until);
		const booked = { id, owner, title, version: version.name, bytes: sound.bytes, made, ends };
		const refused = await this.desk.book(booked, address, most);
		if (refused) await this.ctx.storage.deleteAll();
		return refused;
	}

	//==============================================================================
	// Its sound.

	/** Says which sound is to arrive, and whether it is here already. */
	beginSound(owner: string) {
		const link = this.readOwn(owner);
		if (typeof link === 'string') return link;
		const { bytes, sha256, place, seconds, ends, ready } = link;
		return { bytes, sha256, place, seconds, ends, isHere: ready !== null };
	}

	/** The sound is here, and listeners can open the link. Says whether there still is one. */
	async finishSound() {
		const link = this.read();
		if (!link || link.over !== null) return false;
		this.sql.exec('UPDATE link SET ready = ?', Date.now());
		await this.ctx.storage.setAlarm(link.ends);
		return true;
	}

	/** How it stands with the link, for its owner. */
	getState(owner: string) {
		const link = this.readOwn(owner);
		if (typeof link === 'string') return link;
		return { isReady: link.ready !== null, ends: link.ends, notes: this.notes.size };
	}

	/** Where the sound is, for a listener. */
	getSound(): StoredSound | Reason {
		const link = this.readOpen();
		return link ? { place: link.place, bytes: link.bytes, sha256: link.sha256 } : 'not_found';
	}

	//==============================================================================
	// Its song and notes.

	getSong(): ShownSong | Reason {
		const link = this.readOpen();
		if (!link) return 'not_found';
		const { title, version, date, seconds, ends } = link;
		const { rest } = this.sql.exec<{ rest: string }>('SELECT rest FROM link').one();
		return { title, version: { name: version, date }, seconds, ends, rest };
	}

	/** All the notes, in the song's order, unless whoever asks has them as they are. The tag says which they are. */
	getNotes(writer: string | undefined, known: string | undefined) {
		const link = this.readOpen();
		if (!link) return 'not_found' satisfies Reason;
		const tag = writer ? `${link.changes}-${writer.slice(0, 8)}` : String(link.changes);
		if (tag === known) return { tag };
		const rows = [...this.notes.values()].sort((a, b) => a.at - b.at || a.made - b.made || (a.id < b.id ? -1 : 1));
		return { tag, notes: rows.map((row) => toNote(row, writer)) };
	}

	/** Adds a note, or changes one of the writer's own. */
	putNote(writer: string, id: string, { at, text, name }: SentNote) {
		const link = this.readOpen();
		if (!link) return 'not_found' satisfies Reason;
		if (at > link.seconds) return 'bad_request' satisfies Reason;
		const before = this.notes.get(id);
		if (before && before.writer !== writer) return 'not_yours' satisfies Reason;
		if (!this.hasRoom(writer, before)) return 'too_many' satisfies Reason;
		const row: NoteRow = { id, writer, at, text, name, made: before?.made ?? Date.now() };
		this.changeNotes(
			'INSERT OR REPLACE INTO notes (id, writer, at, text, name, made) VALUES (?, ?, ?, ?, ?, ?)',
			...[id, writer, at, text, name, row.made]
		);
		this.notes.set(id, row);
		return toNote(row, writer);
	}

	/** Takes a note away, which its writer and the link's owner may. One that isn't there is gone already. */
	removeNote(who: string, id: string) {
		const link = this.readOpen();
		if (!link) return 'not_found' satisfies Reason;
		const note = this.notes.get(id);
		if (!note) return undefined;
		if (who !== note.writer && who !== link.owner) return 'not_yours' satisfies Reason;
		this.changeNotes('DELETE FROM notes WHERE id = ?', id);
		this.notes.delete(id);
		return undefined;
	}

	/** The notes, by their IDs. They are read from the database once and kept in memory while someone asks for them: all
	links together may read only so much in a day. */
	private get notes() {
		if (!this.kept) {
			const rows = this.sql.exec<NoteRow>('SELECT id, writer, at, text, name, made FROM notes').toArray();
			this.kept = new Map(rows.map((row) => [row.id, row]));
		}
		return this.kept;
	}

	private hasRoom(writer: string, before: NoteRow | undefined) {
		if (this.sql.databaseSize > limits.linkBytes) return false;
		if (before) return true;
		const own = this.notes.values().reduce((count, note) => count + (note.writer === writer ? 1 : 0), 0);
		return this.notes.size < limits.notesPerLink && own < limits.notesPerWriter;
	}

	private changeNotes(query: string, ...values: SqlStorageValue[]) {
		this.ctx.storage.transactionSync(() => {
			this.sql.exec(query, ...values);
			this.sql.exec('UPDATE link SET changes = changes + 1');
		});
	}

	//==============================================================================
	// Its end.

	/** Takes the link down, for its owner if one is named. */
	async end(owner?: string) {
		const link = owner === undefined ? this.read() : this.readOwn(owner);
		if (!link) return 'not_found' satisfies Reason;
		if (typeof link === 'string') return link;
		await this.clear(link);
		return undefined;
	}

	/** Its day has come, or its sound never came, or something of it couldn't go before. */
	override async alarm() {
		const link = this.read();
		if (link) await this.clear(link);
	}

	/** Lets go of all the link has: at once for everyone who opens it, and what can't go now goes in ten minutes. If its
	sound never arrived, it may be on its way still, and its request may break off once it is stored: the link stays for an
	hour, to delete that too. */
	private async clear({ id, place, ready, over }: Row) {
		const now = Date.now();
		let last = ready === null ? (over ?? now) + hour : now;
		try {
			this.sql.exec('UPDATE link SET over = coalesce(over, ?)', now);
			await this.ctx.storage.setAlarm(Math.max(last, now + tenMinutes));
		} catch (error) {
			// A database without room takes nothing more, but it can still be deleted.
			console.error(error);
			last = now;
		}
		await this.env.SONGS.delete(place);
		await this.desk.release(id);
		if (last <= now) await this.ctx.storage.deleteAll();
	}

	//==============================================================================

	private get sql() {
		return this.ctx.storage.sql;
	}

	private get desk() {
		return this.env.DESK.getByName('desk');
	}

	private read() {
		if (!hasTables(this.ctx.storage)) return undefined;
		return this.sql.exec<Row>(`SELECT ${facts} FROM link`).toArray()[0];
	}

	/** The link, if a listener can open it. */
	private readOpen() {
		const link = this.read();
		return link && link.ready !== null && link.over === null && Date.now() < link.ends ? link : undefined;
	}

	/** The link, if it is this owner's, or why not. */
	private readOwn(owner: string) {
		const link = this.read();
		if (!link || link.over !== null) return 'not_found' satisfies Reason;
		return link.owner === owner ? link : ('not_yours' satisfies Reason);
	}
}

function toNote({ writer: by, ...note }: NoteRow, writer: string | undefined): Note {
	return { ...note, isMine: by === writer };
}
