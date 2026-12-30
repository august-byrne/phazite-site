// SPDX-License-Identifier: AGPL-3.0-or-later
// Where Phazite stopped, as its users sent it: each report is a text of a few lines, which they could read first. Only
// whoever runs this server reads them, on a page of their own.

import { retryable } from 'cloudflare:durable-objects';
import { DurableObject } from 'cloudflare:workers';
import { toText } from './check.ts';
import { limits } from './limits.ts';
import { beginDay, nameNetwork } from './networks.ts';
import type { Reason } from './refusal.ts';
import type { CrashGroup, CrashReports } from './shown.ts';
import { prepareTables, type Step } from './tables.ts';

const milliseconds = 24 * 60 * 60_000;

/** A crash report, and what tells it from others. */
export interface Crash {
	text: string;
	/** What it says of the version, with what tells one build from another. */
	version: string;
	/** Where it stopped in Phazite's own program, or what it was in where nothing of that is known: a module's name and how
	far into it. */
	place: string;
}

/** A line of a report that says where one of the calls was that led there. A module's name can have spaces. */
const calls = /^ +(\S.*\+0x[0-9a-f]+)$/gm;

export function readCrash(body: string): Crash {
	const text = toText(body, 'The report', limits.crashText, { lines: true });
	const places = [...text.matchAll(calls)].map(([, place]) => place!);
	return {
		text,
		version: /^Version: (.{1,60})$/m.exec(text)?.[1] ?? 'Unknown',
		place: (places.find((place) => /^Phazite(\.exe)?\+/.test(place)) ?? places[0] ?? 'Unknown').slice(0, 120),
	};
}

const steps: readonly Step[] = [
	`-- Of when one was made, the day is all there is: where it begins, in milliseconds since 1970.
	CREATE TABLE crashes (
		number INTEGER PRIMARY KEY,
		made INTEGER NOT NULL,
		version TEXT NOT NULL,
		place TEXT NOT NULL,
		text TEXT NOT NULL
	);
	CREATE INDEX places ON crashes (version, place, made);
	CREATE TABLE today (day TEXT NOT NULL, salt TEXT NOT NULL);
	CREATE TABLE networks (network TEXT PRIMARY KEY, sent INTEGER NOT NULL) WITHOUT ROWID;`,
];

/** There is one of these for all. */
export class Crashes extends DurableObject<Env> {
	static {
		// Not so what is added, which would be there twice.
		const { list, forgetPast } = this.prototype;
		retryable(list, forgetPast);
	}

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		prepareTables(ctx.storage, steps);
	}

	/** Keeps a report. One network sends a few in a day. */
	async add({ text, version, place }: Crash, address: string) {
		this.forgetPast(Date.now());
		const network = await nameNetwork(this.sql, address);
		return this.ctx.storage.transactionSync((): Reason | undefined => {
			const [known] = this.sql.exec<{ sent: number }>('SELECT sent FROM networks WHERE network = ?', network).toArray();
			if (known && known.sent >= limits.crashesPerDay) return 'too_much_today';
			const today = Date.now() - (Date.now() % milliseconds);
			const query = 'INSERT INTO crashes (made, version, place, text) VALUES (?, ?, ?, ?) RETURNING number';
			const { number } = this.sql.exec<{ number: number }>(query, today, version, place, text).one();
			// The oldest make room.
			this.sql.exec('DELETE FROM crashes WHERE number <= ?', number - limits.crashes);
			this.sql.exec(
				'INSERT INTO networks VALUES (?, 1) ON CONFLICT (network) DO UPDATE SET sent = sent + 1',
				network
			);
			return undefined;
		});
	}

	/** Them all by where Phazite stopped, as far as the page has room: CrashReports as JSON. */
	list() {
		const places = this.sql.exec<Omit<CrashGroup, 'texts'>>(
			`SELECT version, place, count(*) AS count, min(made) AS first, max(made) AS last FROM crashes
			GROUP BY version, place ORDER BY max(number) DESC`
		);
		const all = places.toArray();
		const groups = all.slice(0, limits.crashGroups).map((group) => {
			const query = 'SELECT text FROM crashes WHERE version = ? AND place = ? ORDER BY made DESC, number DESC LIMIT 3';
			const texts = this.sql.exec<{ text: string }>(query, group.version, group.place).toArray();
			return { ...group, texts: texts.map(({ text }) => text) };
		});
		return JSON.stringify({ groups, places: all.length } satisfies CrashReports);
	}

	/** Forgets what networks did before today, and reports of long ago. */
	forgetPast(now: number) {
		this.ctx.storage.transactionSync(() => {
			if (beginDay(this.sql, now) !== undefined)
				this.sql.exec('DELETE FROM crashes WHERE made < ?', now - limits.crashDays * milliseconds);
		});
	}

	private get sql() {
		return this.ctx.storage.sql;
	}
}
