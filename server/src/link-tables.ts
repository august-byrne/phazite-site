// SPDX-License-Identifier: AGPL-3.0-or-later
// The tables of a link's database (link.ts): the link itself, its mixes and their sound's files, the notes on them and the
// replies to those.

import { getBarPlace } from '../../src/listen/song.ts';
import type { Step } from './tables.ts';

export const steps: readonly Step[] = [
	// The first version, whose links had one song.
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
	addMixes,
	// What is told of a note has its replies from now on, so whoever has the notes asks for them anew.
	`CREATE TABLE replies (
		note TEXT NOT NULL,
		id TEXT NOT NULL,
		writer TEXT NOT NULL,
		text TEXT NOT NULL,
		name TEXT NOT NULL,
		made INTEGER NOT NULL,
		PRIMARY KEY (note, id)
	) WITHOUT ROWID;
	-- The last note and the last reply that each writer deleted themselves, to have back.
	CREATE TABLE removed (
		writer TEXT NOT NULL,
		kind TEXT NOT NULL,
		note TEXT NOT NULL,
		reply TEXT NOT NULL,
		made INTEGER NOT NULL,
		PRIMARY KEY (writer, kind)
	) WITHOUT ROWID;
	UPDATE link SET changes = changes + 1;`,
	// A mix has a file with its sound, and may have one with its stems.
	`CREATE TABLE sounds (
		mix INTEGER NOT NULL,
		-- "sound" or "stems".
		kind TEXT NOT NULL,
		bytes INTEGER NOT NULL,
		sha256 TEXT NOT NULL,
		place TEXT NOT NULL,
		-- When all of it was here.
		here INTEGER,
		-- What is said of each stem, in the order of the file's tracks.
		tracks TEXT NOT NULL DEFAULT '[]',
		PRIMARY KEY (mix, kind)
	) WITHOUT ROWID;
	INSERT INTO sounds (mix, kind, bytes, sha256, place, here)
		SELECT number, 'sound', bytes, sha256, place, ready FROM mixes;
	ALTER TABLE mixes DROP COLUMN bytes;
	ALTER TABLE mixes DROP COLUMN sha256;
	ALTER TABLE mixes DROP COLUMN place;
	CREATE TRIGGER mix_gone AFTER DELETE ON mixes BEGIN DELETE FROM sounds WHERE mix = OLD.number; END;

	-- The stem that a note is about, by its name.
	ALTER TABLE notes ADD COLUMN stem TEXT NOT NULL DEFAULT '';
	UPDATE link SET changes = changes + 1;`,
];

/** Has a link hold several mixes: the song it had is the first. */
function addMixes(sql: SqlStorage) {
	sql.exec(`
		ALTER TABLE link RENAME TO song;
		CREATE TABLE link (
			one INTEGER PRIMARY KEY CHECK (one = 1),
			id TEXT NOT NULL,
			owner TEXT NOT NULL,
			-- The number of the last mix that was added, which no other gets.
			last INTEGER NOT NULL DEFAULT 0,
			-- How often what listeners see of it changed: its notes, and which mixes there are.
			changes INTEGER NOT NULL DEFAULT 0
		);
		-- What is told of the notes is more from now on, so whoever has them asks for them anew.
		INSERT INTO link SELECT one, id, owner, 1, changes + 1 FROM song;

		CREATE TABLE mixes (
			number INTEGER PRIMARY KEY,
			title TEXT NOT NULL,
			version TEXT NOT NULL,
			date TEXT NOT NULL,
			seconds REAL NOT NULL,
			bytes INTEGER NOT NULL,
			sha256 TEXT NOT NULL,
			place TEXT NOT NULL,
			made INTEGER NOT NULL,
			until INTEGER NOT NULL,
			ends INTEGER NOT NULL,
			booked INTEGER,
			ready INTEGER,
			over INTEGER,
			-- The last, as what stands behind something so large is slower to reach.
			rest TEXT NOT NULL
		);
		INSERT INTO mixes
			SELECT one, title, version, date, seconds, bytes, sha256, place, made, made + 3600000, ends, made, ready, over, rest
			FROM song;
		DROP TABLE song;

		ALTER TABLE notes ADD COLUMN mix INTEGER NOT NULL DEFAULT 1;
		ALTER TABLE notes ADD COLUMN version TEXT NOT NULL DEFAULT '';
		ALTER TABLE notes ADD COLUMN bar REAL NOT NULL DEFAULT 1;
		ALTER TABLE notes ADD COLUMN done INTEGER;
		UPDATE notes SET version = (SELECT version FROM mixes);
	`);
	for (const { rest } of sql.exec<{ rest: string }>('SELECT rest FROM mixes').toArray()) {
		const { bars } = JSON.parse(rest);
		for (const { id, at } of sql.exec<{ id: string; at: number }>('SELECT id, at FROM notes').toArray())
			sql.exec('UPDATE notes SET bar = ? WHERE id = ?', getBarPlace({ bars }, at), id);
	}
}
