// SPDX-License-Identifier: AGPL-3.0-or-later
// The notes on a link. They are read from its database once and kept in memory while someone asks for them: all links
// together may read only so much in a day.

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
};

/** A note as whoever asks gets it. */
export interface Note extends Place {
	id: string;
	text: string;
	name: string;
	/** When it was written, in milliseconds. */
	made: number;
	/** Whether the song's owner ticked it off. */
	isDone: boolean;
	/** Whether whoever asks wrote it. */
	isMine: boolean;
}

export type NoteRow = Place & {
	id: string;
	/** The SHA-256 of its writer's key. */
	writer: string;
	text: string;
	name: string;
	made: number;
	/** When it was ticked off. */
	done: number | null;
};

const columns = ['id', 'writer', 'mix', 'version', 'at', 'bar', 'text', 'name', 'made', 'done'] as const;

export class LinkNotes {
	private readonly getSQL: () => Pick<SqlStorage, 'exec'>;
	/** By their IDs, once they were read. */
	private kept: Map<string, NoteRow> | undefined;

	constructor(getSQL: () => Pick<SqlStorage, 'exec'>) {
		this.getSQL = getSQL;
	}

	find(id: string) {
		return this.rows.get(id);
	}

	/** All of them, in the song's order. */
	list(reader: string | undefined) {
		const rows = [...this.rows.values()].sort((a, b) => a.bar - b.bar || a.made - b.made || (a.id < b.id ? -1 : 1));
		return rows.map((row) => toNote(row, reader));
	}

	count() {
		const open = this.rows.values().reduce((count, { done }) => count + (done === null ? 1 : 0), 0);
		return { notes: this.rows.size, openNotes: open };
	}

	/** Whether one more may come, from this writer too. */
	hasRoomFor(writer: string) {
		const own = this.rows.values().reduce((count, note) => count + (note.writer === writer ? 1 : 0), 0);
		return this.rows.size < limits.notesPerLink && own < limits.notesPerWriter;
	}

	write(row: NoteRow) {
		const places = columns.map(() => '?').join(', ');
		const values = columns.map((column) => row[column]);
		this.getSQL().exec(`INSERT OR REPLACE INTO notes (${columns.join(', ')}) VALUES (${places})`, ...values);
		this.rows.set(row.id, row);
	}

	remove(id: string) {
		this.getSQL().exec('DELETE FROM notes WHERE id = ?', id);
		this.rows.delete(id);
	}

	/** Has them read anew, as when a change of the database was taken back. */
	forget() {
		this.kept = undefined;
	}

	private get rows() {
		if (!this.kept) {
			const rows = this.getSQL().exec<NoteRow>(`SELECT ${columns.join(', ')} FROM notes`).toArray();
			this.kept = new Map(rows.map((row) => [row.id, row]));
		}
		return this.kept;
	}
}

export function toNote({ writer, done, ...note }: NoteRow, reader: string | undefined): Note {
	return { ...note, isDone: done !== null, isMine: writer === reader };
}
