// SPDX-License-Identifier: AGPL-3.0-or-later
// The notes on a link, with the replies to each. They are read from its database once and kept in memory while someone
// asks for them: all links together may read only so much in a day.

import { limits } from './limits.ts';

/** What a note is about: a moment in one of the link's mixes. */
export type Place = {
	/** The mix's number, and the name of that version, as a note stays when its mix goes. */
	mix: number;
	version: string;
	/** In seconds from the mix's start. */
	at: number;
	/** The same in bars, from 1 and with a fraction, by which it has its place on other mixes too. */
	bar: number;
	/** The stem it is about, by its name, where its writer heard that one alone. Otherwise nothing. */
	stem: string;
};

/** What a note and a reply have in common, for whoever asks. */
interface Words {
	id: string;
	text: string;
	name: string;
	/** When it was written, in milliseconds. */
	made: number;
	/** Whether whoever asks wrote it. */
	isMine: boolean;
}

/** A note as whoever asks gets it. */
export interface Note extends Place, Words {
	/** Whether the song's owner ticked it off. */
	isDone: boolean;
	/** The oldest first. */
	replies: Reply[];
}

export interface Reply extends Words {
	/** Whether the song's owner wrote it. */
	isFromOwner: boolean;
}

type WordsRow = {
	id: string;
	/** The SHA-256 of its writer's key. */
	writer: string;
	text: string;
	name: string;
	made: number;
};

export type NoteRow = Place &
	WordsRow & {
		/** When it was ticked off. */
		done: number | null;
	};

export type ReplyRow = WordsRow & {
	/** The ID of the note it is to. */
	note: string;
};

/** The last note, or the last reply, that someone deleted of their own: they may want it back, and send it again. It isn't
there, and nobody else can write under its ID. */
type RemovedRow = {
	writer: string;
	kind: 'note' | 'reply';
	/** The replies to a note stay as long as this does. */
	note: string;
	/** The reply's ID, or nothing for a note. */
	reply: string;
	/** When it was written, so that it is where it was. */
	made: number;
};

const noteColumns = ['id', 'writer', 'mix', 'version', 'at', 'bar', 'stem', 'text', 'name', 'made', 'done'] as const;
const replyColumns = ['note', 'id', 'writer', 'text', 'name', 'made'] as const;
const removedColumns = ['writer', 'kind', 'note', 'reply', 'made'] as const;

/** All that is kept of a link's. */
interface Kept {
	/** The SHA-256 of the key of the song's owner. */
	owner: string;
	/** By their IDs. */
	notes: Map<string, NoteRow>;
	/** By the ID of the note they are to, and then by their own. */
	replies: Map<string, Map<string, ReplyRow>>;
	/** By their writers and what they are (`getKey()`). */
	removed: Map<string, RemovedRow>;
}

export class LinkNotes {
	private readonly getSQL: () => Pick<SqlStorage, 'exec'>;
	/** Once it was read. */
	private read: Kept | undefined;

	constructor(getSQL: () => Pick<SqlStorage, 'exec'>) {
		this.getSQL = getSQL;
	}

	find(id: string) {
		return this.kept.notes.get(id);
	}

	findReply(note: string, id: string) {
		return this.kept.replies.get(note)?.get(id);
	}

	/** When a note, or a reply to it, was written that isn't there: now, or, if its writer deleted it last, back then. */
	getTimeToWrite(note: string, reply?: string) {
		return this.findRemoved(note, reply)?.made ?? Date.now();
	}

	/** Whether someone else deleted a note, or a reply to it, and may have it back. */
	isKeptForAnother(writer: string, note: string, reply?: string) {
		const removed = this.findRemoved(note, reply);
		return removed !== undefined && removed.writer !== writer;
	}

	/** All of them, in the song's order, for whoever has the key with this SHA-256, if any. */
	list(reader: string | undefined) {
		const rows = [...this.kept.notes.values()].sort((a, b) => a.bar - b.bar || compareAge(a, b));
		return rows.map((row) => this.show(row, reader));
	}

	/** A note with its replies, for whoever has this key. */
	show({ writer, done, ...note }: NoteRow, reader: string | undefined): Note {
		const { owner, replies } = this.kept;
		const rows = [...(replies.get(note.id)?.values() ?? [])].sort(compareAge);
		return {
			...note,
			isDone: done !== null,
			isMine: writer === reader,
			replies: rows.map(({ note, writer, ...reply }) => ({
				...reply,
				isMine: writer === reader,
				isFromOwner: writer === owner,
			})),
		};
	}

	count() {
		const { notes } = this.kept;
		return { notes: notes.size, openNotes: notes.values().filter(({ done }) => done === null).toArray().length };
	}

	/** Whether one more may come, from this writer too. */
	hasRoomFor(writer: string) {
		return hasRoom([...this.kept.notes.values()], writer, limits.notesPerLink, limits.notesPerWriter);
	}

	/** Those to a note that is gone don't count. */
	hasRoomForReply(writer: string) {
		const { notes, replies } = this.kept;
		const shown = [...replies].flatMap(([note, replies]) => (notes.has(note) ? [...replies.values()] : []));
		return hasRoom(shown, writer, limits.repliesPerLink, limits.repliesPerWriter);
	}

	write(row: NoteRow) {
		this.insert('notes', noteColumns, row);
		this.kept.notes.set(row.id, row);
		this.unsetRemoved(this.findRemoved(row.id));
	}

	writeReply(row: ReplyRow) {
		this.insert('replies', replyColumns, row);
		const { replies } = this.kept;
		replies.set(row.note, (replies.get(row.note) ?? new Map<string, ReplyRow>()).set(row.id, row));
		this.unsetRemoved(this.findRemoved(row.note, row.id));
	}

	/** Takes a note away, and with it its replies, unless its writer does so, who may have them back with it. */
	remove({ id, writer, made }: NoteRow, who: string) {
		this.getSQL().exec('DELETE FROM notes WHERE id = ?', id);
		this.kept.notes.delete(id);
		if (who === writer) this.setRemoved({ writer, kind: 'note', note: id, reply: '', made });
		else this.removeReplies(id);
	}

	removeReply({ note, id, writer, made }: ReplyRow, who: string) {
		this.getSQL().exec('DELETE FROM replies WHERE note = ? AND id = ?', note, id);
		this.kept.replies.get(note)?.delete(id);
		if (who === writer) this.setRemoved({ writer, kind: 'reply', note, reply: id, made });
	}

	/** What people deleted and might have back, but for this note. */
	listRemoved(except?: string) {
		return [...this.kept.removed.values()].filter(({ kind, note }) => kind === 'reply' || note !== except);
	}

	/** Has nobody have these back, nor the replies to them. */
	letGo(rows: readonly RemovedRow[]) {
		for (const row of rows) {
			if (row.kind === 'note') this.removeReplies(row.note);
			this.unsetRemoved(row);
		}
	}

	removeAll() {
		for (const table of ['notes', 'replies', 'removed']) this.getSQL().exec(`DELETE FROM ${table}`);
		this.forget();
	}

	/** Has them read anew, as when a change of the database was taken back. */
	forget() {
		this.read = undefined;
	}

	private findRemoved(note: string, reply = '') {
		return this.kept.removed.values().find((row) => row.note === note && row.reply === reply);
	}

	/** Remembers what someone deleted. The note, or the reply, that they deleted before that is gone for good. */
	private setRemoved(row: RemovedRow) {
		const before = this.kept.removed.get(getKey(row));
		if (before) this.letGo([before]);
		this.insert('removed', removedColumns, row);
		this.kept.removed.set(getKey(row), row);
	}

	private unsetRemoved(row: RemovedRow | undefined) {
		if (!row) return;
		this.getSQL().exec('DELETE FROM removed WHERE writer = ? AND kind = ?', row.writer, row.kind);
		this.kept.removed.delete(getKey(row));
	}

	private removeReplies(note: string) {
		this.getSQL().exec('DELETE FROM replies WHERE note = ?', note);
		this.kept.replies.delete(note);
	}

	private insert<Row>(table: string, columns: readonly (keyof Row & string)[], row: Row) {
		const places = columns.map(() => '?').join(', ');
		const values = columns.map((column) => row[column] as SqlStorageValue);
		this.getSQL().exec(`INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${places})`, ...values);
	}

	private get kept(): Kept {
		if (!this.read) {
			const sql = this.getSQL();
			const { owner } = sql.exec<{ owner: string }>('SELECT owner FROM link').one();
			const notes = sql.exec<NoteRow>(`SELECT ${noteColumns.join(', ')} FROM notes`).toArray();
			const replies = sql.exec<ReplyRow>(`SELECT ${replyColumns.join(', ')} FROM replies`).toArray();
			const removed = sql.exec<RemovedRow>(`SELECT ${removedColumns.join(', ')} FROM removed`).toArray();
			const byNotes = Map.groupBy(replies, ({ note }) => note);
			this.read = {
				owner,
				notes: new Map(notes.map((row) => [row.id, row])),
				replies: new Map([...byNotes].map(([note, rows]) => [note, new Map(rows.map((row) => [row.id, row]))])),
				removed: new Map(removed.map((row) => [getKey(row), row])),
			};
		}
		return this.read;
	}
}

/** Under which someone has a last note, and a last reply, that they deleted. */
function getKey({ writer, kind }: RemovedRow) {
	return `${writer} ${kind}`;
}

/** Which of two was written first. */
function compareAge(a: WordsRow, b: WordsRow) {
	return a.made - b.made || (a.id < b.id ? -1 : 1);
}

function hasRoom(rows: readonly WordsRow[], writer: string, most: number, mostOfOne: number) {
	return rows.length < most && rows.filter((row) => row.writer === writer).length < mostOfOne;
}
