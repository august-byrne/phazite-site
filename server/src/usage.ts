// SPDX-License-Identifier: AGPL-3.0-or-later
// How Phazite is used, by everyone who agreed to have it say so. What one copy of Phazite counted in a day is added to the
// totals of that day, and not kept by itself. Anyone may see those of the last days together.

import { retryable } from 'cloudflare:durable-objects';
import { DurableObject } from 'cloudflare:workers';
import names from '../../src/generated/commands.json' with { type: 'json' };
import { type UsageRecord, writeDay } from './day.ts';
import { limits } from './limits.ts';
import { beginDay, nameNetwork } from './networks.ts';
import type { Reason } from './refusal.ts';
import type { Summary } from './shown.ts';
import { prepareTables, type Step } from './tables.ts';

const milliseconds = 24 * 60 * 60_000;

/** How many people something is true of, and how much of it there was: minutes, times or crashes. */
type Tally = [people: number, amount: number];

/** What everyone's numbers of a day come to, but for how many there were. */
interface Totals {
	versions: Record<string, Tally>;
	systems: Record<string, Tally>;
	minutes: Record<string, Tally>;
	commands: Record<string, Tally>;
}

const steps: readonly Step[] = [
	`-- A day is a number, 20261230, so that it needs no index.
	CREATE TABLE days (day INTEGER PRIMARY KEY, people INTEGER NOT NULL, crashed INTEGER NOT NULL, totals TEXT NOT NULL);
	-- What everyone sees.
	CREATE TABLE shown (summary TEXT);
	INSERT INTO shown VALUES (NULL);
	CREATE TABLE today (day TEXT NOT NULL, salt TEXT NOT NULL);
	CREATE TABLE networks (network TEXT PRIMARY KEY, sent INTEGER NOT NULL) WITHOUT ROWID;`,
];

const toNumberOfDay = (day: string) => Number(day.replaceAll('-', ''));
const fromNumberOfDay = (day: number) => String(day).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');
/** Whether Phazite had this command as the server was built. */
const isKnown = (command: string) => Object.hasOwn(names, command);

/** What there is to see before enough people have sent something. */
const nothing: Summary = {
	days: [],
	from: '',
	to: '',
	people: 0,
	crashed: 0,
	versions: [],
	systems: [],
	parts: [],
	commands: [],
};

/** There is one of these for all. */
export class Usage extends DurableObject<Env> {
	static {
		// Not so what is added, which would count twice.
		const { summarize, summarizeAll, forgetPast } = this.prototype;
		retryable(summarize, summarizeAll, forgetPast);
	}

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		prepareTables(ctx.storage, steps);
	}

	/** Adds what one copy of Phazite counted. One network sends a few in a day, as a copy does that wasn't used for a
	week: what somebody makes up weighs no more than that. */
	async add({ day, version, system, crashed, minutes, commands }: UsageRecord, address: string) {
		this.forgetPast(Date.now());
		const network = await nameNetwork(this.sql, address);
		return this.ctx.storage.transactionSync((): Reason | undefined => {
			const [known] = this.sql.exec<{ sent: number }>('SELECT sent FROM networks WHERE network = ?', network).toArray();
			if (known && known.sent >= limits.usagePerDay) return 'too_much_today';
			const query = 'SELECT people, crashed, totals FROM days WHERE day = ?';
			const [row] = this.sql.exec<{ people: number; crashed: number; totals: string }>(query, toNumberOfDay(day)).toArray();
			const totals: Totals = row ? JSON.parse(row.totals) : { versions: {}, systems: {}, minutes: {}, commands: {} };
			addTo(totals.versions, { [version]: Number(crashed) }, limits.usageVersions);
			addTo(totals.systems, { [system]: 0 });
			addTo(totals.minutes, minutes);
			addTo(totals.commands, commands, limits.usageNames, isKnown);
			this.sql.exec(
				'INSERT OR REPLACE INTO days VALUES (?, ?, ?, ?)',
				...[toNumberOfDay(day), (row?.people ?? 0) + 1, (row?.crashed ?? 0) + Number(crashed), JSON.stringify(totals)]
			);
			this.sql.exec(
				'INSERT INTO networks VALUES (?, 1) ON CONFLICT (network) DO UPDATE SET sent = sent + 1',
				network
			);
			return undefined;
		});
	}

	/** What everyone may see: a Summary as JSON. */
	summarize() {
		const { summary } = this.sql.exec<{ summary: string | null }>('SELECT summary FROM shown').one();
		return summary ?? JSON.stringify(nothing);
	}

	/** The same with all that has come so far, for whoever runs the server. */
	summarizeAll(now: number) {
		return JSON.stringify(this.addUp(now, 1));
	}

	/** Once a day: forgets what networks did before, and adds up anew what everyone sees. That waits for a day on which
	enough of them sent something, as anybody could read what a few did from what they changed. Those of several days don't
	count together: they may be one and the same. */
	forgetPast(now: number) {
		this.ctx.storage.transactionSync(() => {
			const networks = beginDay(this.sql, now) ?? 0;
			if (networks < limits.usageTogether) return;
			// Of yesterday, not all has come.
			this.sql.exec('UPDATE shown SET summary = ?', JSON.stringify(this.addUp(now, 2)));
		});
	}

	/** What the numbers of the days until this one come to, which was so many days ago. */
	private addUp(now: number, last: number): Summary {
		const [to, from, first] = [1, limits.usageDaysAdded, limits.usageDaysShown].map((days) =>
			writeDay(now - (last + days - 1) * milliseconds)
		) as [string, string, string];
		// Without how many crashed: of a day with a single person, that would say it of them.
		const days = this.sql.exec<{ day: number; people: number }>(
			'SELECT day, people FROM days WHERE day BETWEEN ? AND ? ORDER BY day',
			...[first, to].map(toNumberOfDay)
		);
		const added: Totals = { versions: {}, systems: {}, minutes: {}, commands: {} };
		let [people, crashed] = [0, 0];
		for (const row of this.sql.exec<{ people: number; crashed: number; totals: string }>(
			'SELECT people, crashed, totals FROM days WHERE day >= ?',
			toNumberOfDay(from)
		)) {
			people += row.people;
			crashed += row.crashed;
			const totals: Totals = JSON.parse(row.totals);
			for (const kind of ['versions', 'systems', 'minutes', 'commands'] as const) join(added[kind], totals[kind]);
		}
		const commands = list(added.commands, (command, people, times) => ({ command, people, times }));
		// Each day has room for its own made-up names, but the page only for one day's.
		const tooMany = new Set(commands.filter(({ command }) => !isKnown(command)).slice(limits.usageNames));
		return {
			days: days.toArray().map(({ day, people }) => ({ day: fromNumberOfDay(day), people })),
			...{ from, to, people, crashed },
			versions: list(added.versions, (version, people, crashed) => ({ version, people, crashed })).slice(0, limits.usageVersions),
			systems: list(added.systems, (system, people) => ({ system, people })),
			parts: list(added.minutes, (part, people, minutes) => ({ part, people, minutes })),
			commands: commands.filter((command) => !tooMany.has(command)),
		};
	}

	private get sql() {
		return this.ctx.storage.sql;
	}
}

/** Adds one person's amounts. Of the names that this server doesn't know, only so many have room: for one more, the one
that the fewest people had goes. */
function addTo(tallies: Record<string, Tally>, amounts: Record<string, number>, most = Infinity, isKnown = (_: string) => false) {
	const strange = new Set(Object.keys(tallies).filter((name) => !isKnown(name)));
	for (const [name, amount] of Object.entries(amounts)) {
		if (!tallies[name] && !isKnown(name)) {
			if (strange.size >= most) {
				const rarest = [...strange].reduce((a, b) => (tallies[b]![0] < tallies[a]![0] ? b : a));
				strange.delete(rarest);
				delete tallies[rarest];
			}
			strange.add(name);
		}
		const tally = (tallies[name] ??= [0, 0]);
		tally[0] += 1;
		tally[1] += amount;
	}
}

function join(tallies: Record<string, Tally>, more: Record<string, Tally>) {
	for (const [name, [people, amount]] of Object.entries(more)) {
		const tally = (tallies[name] ??= [0, 0]);
		tally[0] += people;
		tally[1] += amount;
	}
}

/** What the most people did first. */
function list<T>(tallies: Record<string, Tally>, describe: (name: string, people: number, amount: number) => T) {
	const sorted = Object.entries(tallies).sort(([a, [people]], [b, [more]]) => more - people || (a < b ? -1 : 1));
	return sorted.map(([name, [people, amount]]) => describe(name, people, amount));
}
