// SPDX-License-Identifier: AGPL-3.0-or-later
// What no link knows by itself: how much all of them take together, which are whose, how much came from one network
// today, and what was reported. There is one, and it is asked only when a link is made, goes or is reported: to listen
// and to leave notes nobody waits for it.

import { retryable } from 'cloudflare:durable-objects';
import { DurableObject } from 'cloudflare:workers';
import { limits } from './limits.ts';
import type { Report } from './note.ts';
import type { Reason } from './refusal.ts';
import { prepareTables } from './tables.ts';

export interface BookedLink {
	id: string;
	owner: string;
	title: string;
	version: string;
	bytes: number;
	made: number;
	ends: number;
}

const steps = [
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
];

const hour = 60 * 60_000;
/** How many links are taken down in one go. */
const atOnce = 50;

export class Desk extends DurableObject<Env> {
	static {
		// Asked twice, each does what it does once. Not so a report, of which there would be two.
		const { book, release, list, getDue, forgetPast } = this.prototype;
		retryable(book, release, list, getDue, forgetPast);
	}

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		prepareTables(ctx.storage, steps);
	}

	/** Takes a place for a link, if there is one: among its owner's, among what this network sent today, and in all. */
	async book({ id, owner, title, version, bytes, made, ends }: BookedLink, address: string, most: number) {
		const network = await this.nameNetwork(address);
		return this.ctx.storage.transactionSync((): Reason | undefined => {
			if (this.sql.exec('SELECT 1 FROM links WHERE id = ?', id).toArray().length > 0) return undefined;
			const own = this.add('SELECT count(*) AS links, total(bytes) AS bytes FROM links WHERE owner = ?', owner);
			if (own.links >= limits.linksPerOwner || own.bytes + bytes > limits.bytesPerOwner) return 'too_many';
			const today = this.getToday(network);
			if (today.links >= limits.linksPerDay || today.bytes + bytes > limits.bytesPerDay) return 'too_much_today';
			const all = this.getTotals();
			if (all.links >= limits.links || all.bytes + bytes > most) return 'full';

			this.sql.exec(
				'INSERT INTO links (id, owner, title, version, bytes, made, ends) VALUES (?, ?, ?, ?, ?, ?, ?)',
				...[id, owner, title, version, bytes, made, ends]
			);
			this.sql.exec(
				`INSERT INTO networks (network, links, bytes) VALUES (?, 1, ?)
				ON CONFLICT (network) DO UPDATE SET links = links + 1, bytes = bytes + excluded.bytes`,
				...[network, bytes]
			);
			return undefined;
		});
	}

	/** Gives a link's place back. */
	release(id: string) {
		this.sql.exec('DELETE FROM links WHERE id = ?', id);
	}

	/** Someone's links, the newest first. */
	list(owner: string) {
		const query = 'SELECT id, title, version, bytes, made, ends FROM links WHERE owner = ? ORDER BY made DESC';
		return this.sql.exec<Omit<BookedLink, 'owner'>>(query, owner).toArray();
	}

	/** Writes down a report of a link's song. One network makes a few in a day, so that nobody uses up a link's alone. */
	async report(id: string, title: string, { reason, text, from }: Report, address: string) {
		const network = await this.nameNetwork(address);
		return this.ctx.storage.transactionSync((): Reason | undefined => {
			if (this.add('SELECT count(*) AS reports FROM reports WHERE link = ?', id).reports >= limits.reportsPerLink)
				return 'too_many';
			if (this.getToday(network).reports >= limits.reportsPerDay) return 'too_much_today';
			if (this.getTotals().reports >= limits.reports) return 'full';
			this.sql.exec(
				'INSERT INTO reports (made, link, title, reason, text, sender) VALUES (?, ?, ?, ?, ?, ?)',
				...[Date.now(), id, title, reason, text, from]
			);
			this.sql.exec(
				`INSERT INTO networks (network, reports) VALUES (?, 1)
				ON CONFLICT (network) DO UPDATE SET reports = reports + 1`,
				network
			);
			return undefined;
		});
	}

	/** Links to take down, so many at a time: those a report was found to be right about, and those that should have ended
	a while ago. */
	getDue(now: number) {
		const reported = 'SELECT id FROM links WHERE id IN (SELECT link FROM reports WHERE remove = 1) LIMIT ?';
		const late = 'SELECT id FROM links WHERE ends < ? LIMIT ?';
		const find = (query: string, ...values: number[]) => this.sql.exec<{ id: string }>(query, ...values, atOnce).toArray();
		const due = [...find(reported), ...find(late, now - 2 * hour)].map(({ id }) => id);
		return [...new Set(due)].slice(0, atOnce);
	}

	/** Forgets what networks did before today, and reports of long ago. */
	forgetPast(now: number) {
		const day = new Date(now).toISOString().slice(0, 10);
		this.ctx.storage.transactionSync(() => {
			if (this.sql.exec('SELECT 1 FROM today WHERE day = ?', day).toArray().length > 0) return;
			this.sql.exec('DELETE FROM networks');
			this.sql.exec('DELETE FROM today');
			this.sql.exec('INSERT INTO today VALUES (?, ?)', day, crypto.randomUUID());
			this.sql.exec('DELETE FROM reports WHERE made < ?', now - limits.reportDays * 24 * hour);
		});
	}

	/** What stands for a network until the day is over. After that nobody can tell which one it was. */
	private async nameNetwork(address: string) {
		this.forgetPast(Date.now());
		const { salt } = this.sql.exec<{ salt: string }>('SELECT salt FROM today').one();
		const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt} ${address}`));
		return new Uint8Array(hash).toHex().slice(0, 32);
	}

	private add(query: string, ...values: string[]) {
		return this.sql.exec<{ links: number; bytes: number; reports: number }>(query, ...values).one();
	}

	/** What a network did today. */
	private getToday(network: string) {
		const sums = 'total(links) AS links, total(bytes) AS bytes, total(reports) AS reports';
		return this.add(`SELECT ${sums} FROM networks WHERE network = ?`, network);
	}

	private getTotals() {
		return this.add('SELECT links, bytes, reports FROM totals');
	}

	private get sql() {
		return this.ctx.storage.sql;
	}
}
