// SPDX-License-Identifier: AGPL-3.0-or-later
// The tables of the desk's database (desk.ts): the mixes that have a place, what networks sent today, and the reports.

import type { Step } from './tables.ts';

export const steps: readonly Step[] = [
	// The first version, whose links had one song.
	`CREATE TABLE links (
		id TEXT PRIMARY KEY,
		owner TEXT NOT NULL,
		title TEXT NOT NULL,
		version TEXT NOT NULL,
		bytes INTEGER NOT NULL,
		made INTEGER NOT NULL,
		ends INTEGER NOT NULL
	) WITHOUT ROWID;
	CREATE INDEX links_by_owner ON links (owner);
	CREATE INDEX links_by_end ON links (ends);

	CREATE TABLE today (day TEXT NOT NULL, salt TEXT NOT NULL);
	CREATE TABLE networks (
		network TEXT PRIMARY KEY,
		links INTEGER NOT NULL DEFAULT 0,
		bytes INTEGER NOT NULL DEFAULT 0,
		reports INTEGER NOT NULL DEFAULT 0
	) WITHOUT ROWID;

	-- Whoever runs the server reads them in Cloudflare's dashboard, and sets "remove" to 1 to have the link taken down.
	CREATE TABLE reports (
		number INTEGER PRIMARY KEY,
		made INTEGER NOT NULL,
		link TEXT NOT NULL,
		title TEXT NOT NULL,
		reason TEXT NOT NULL,
		text TEXT NOT NULL,
		sender TEXT NOT NULL,
		remove INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX reports_by_link ON reports (link);
	CREATE INDEX reports_to_do ON reports (link) WHERE remove = 1;

	-- Counted as they come and go, since going through all of them would take ever longer.
	CREATE TABLE totals (links INTEGER NOT NULL, bytes INTEGER NOT NULL, reports INTEGER NOT NULL);
	INSERT INTO totals VALUES (0, 0, 0);
	CREATE TRIGGER link_booked AFTER INSERT ON links
		BEGIN UPDATE totals SET links = links + 1, bytes = bytes + NEW.bytes; END;
	CREATE TRIGGER link_released AFTER DELETE ON links
		BEGIN UPDATE totals SET links = links - 1, bytes = bytes - OLD.bytes; END;
	CREATE TRIGGER report_made AFTER INSERT ON reports BEGIN UPDATE totals SET reports = reports + 1; END;
	CREATE TRIGGER report_gone AFTER DELETE ON reports BEGIN UPDATE totals SET reports = reports - 1; END;`,

	// A link has several mixes, each with a row of its own.
	`CREATE TABLE mixes (
		link TEXT NOT NULL,
		number INTEGER NOT NULL,
		owner TEXT NOT NULL,
		title TEXT NOT NULL,
		version TEXT NOT NULL,
		bytes INTEGER NOT NULL,
		made INTEGER NOT NULL,
		ends INTEGER NOT NULL,
		PRIMARY KEY (link, number)
	) WITHOUT ROWID;
	INSERT INTO mixes SELECT id, 1, owner, title, version, bytes, made, ends FROM links;
	DROP TABLE links;
	CREATE INDEX mixes_by_owner ON mixes (owner);
	CREATE INDEX mixes_by_end ON mixes (ends);
	ALTER TABLE networks RENAME COLUMN links TO mixes;

	-- A link counts from its first mix to its last.
	CREATE TRIGGER mix_booked AFTER INSERT ON mixes
		BEGIN UPDATE totals SET bytes = bytes + NEW.bytes,
			links = links + NOT EXISTS (SELECT 1 FROM mixes WHERE link = NEW.link AND number <> NEW.number); END;
	CREATE TRIGGER mix_released AFTER DELETE ON mixes
		BEGIN UPDATE totals SET bytes = bytes - OLD.bytes,
			links = links - NOT EXISTS (SELECT 1 FROM mixes WHERE link = OLD.link); END;`,

	// A mix takes less room once its stems have gone.
	`CREATE TRIGGER mix_resized AFTER UPDATE OF bytes ON mixes
		BEGIN UPDATE totals SET bytes = bytes + NEW.bytes - OLD.bytes; END;`,
];
