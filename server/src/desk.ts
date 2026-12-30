// SPDX-License-Identifier: AGPL-3.0-or-later
// What no link knows by itself: how much all of them take together, which are whose, how much came from one network
// today, and what was reported. There is one, and it is asked only when a mix comes or goes, or a link is reported: to
// listen and to leave notes nobody waits for it.

import { retryable } from 'cloudflare:durable-objects';
import { DurableObject } from 'cloudflare:workers';
import { steps } from './desk-tables.ts';
import { limits } from './limits.ts';
import type { Report } from './note.ts';
import type { Reason } from './refusal.ts';
import { prepareTables } from './tables.ts';

/** A mix on a link, as the desk has it. */
export type BookedMix = {
	link: string;
	number: number;
	owner: string;
	title: string;
	version: string;
	bytes: number;
	made: number;
	ends: number;
};

const hour = 60 * 60_000;
/** How much is taken down in one go. */
const atOnce = 50;

export class Desk extends DurableObject<Env> {
	static {
		// Asked twice, each does what it does once. Not so a report, of which there would be two.
		const { check, book, release, list, getDue, forgetPast } = this.prototype;
		retryable(check, book, release, list, getDue, forgetPast);
	}

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		prepareTables(ctx.storage, steps);
	}

	/** Says why a new link would get no place for its first mix, if so. Asked before anything of it is written, as all
	links together may write only so much in a day. */
	async check({ owner, bytes }: Pick<BookedMix, 'owner' | 'bytes'>, address: string, most: number) {
		return this.findWhyNot({ owner, bytes, isNew: true }, await this.nameNetwork(address), most);
	}

	/** Takes a place for a mix, if there is one. */
	async book({ link, number, owner, title, version, bytes, made, ends }: BookedMix, address: string, most: number) {
		const network = await this.nameNetwork(address);
		return this.ctx.storage.transactionSync((): Reason | undefined => {
			const numbers = this.sql.exec('SELECT number FROM mixes WHERE link = ?', link).toArray();
			if (numbers.some((row) => row.number === number)) return undefined;
			const refused = this.findWhyNot({ owner, bytes, isNew: numbers.length === 0 }, network, most);
			if (refused) return refused;

			this.sql.exec(
				'INSERT INTO mixes (link, number, owner, title, version, bytes, made, ends) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
				...[link, number, owner, title, version, bytes, made, ends]
			);
			this.sql.exec(
				`INSERT INTO networks (network, mixes, bytes) VALUES (?, 1, ?)
				ON CONFLICT (network) DO UPDATE SET mixes = mixes + 1, bytes = bytes + excluded.bytes`,
				...[network, bytes]
			);
			return undefined;
		});
	}

	/** Why there is no place for a mix, if so: among its owner's links, if its own is new, among what this network sent
	today, or in all. */
	private findWhyNot(mix: { owner: string; bytes: number; isNew: boolean }, network: string, most: number) {
		const { owner, bytes, isNew } = mix;
		const own = this.add('SELECT count(DISTINCT link) AS links FROM mixes WHERE owner = ?', owner);
		if (isNew && own.links >= limits.linksPerOwner) return 'too_many' satisfies Reason;
		const today = this.getToday(network);
		if (today.mixes >= limits.mixesPerDay || today.bytes + bytes > limits.bytesPerDay)
			return 'too_much_today' satisfies Reason;
		const all = this.getTotals();
		if ((isNew && all.links >= limits.links) || all.bytes + bytes > most) return 'full' satisfies Reason;
		return undefined;
	}

	/** Gives the places of these mixes back, or all that a link has. */
	release(link: string, numbers?: number[]) {
		if (!numbers) this.sql.exec('DELETE FROM mixes WHERE link = ?', link);
		for (const number of numbers ?? []) this.sql.exec('DELETE FROM mixes WHERE link = ? AND number = ?', link, number);
	}

	/** The mixes on someone's links, the newest first. */
	list(owner: string) {
		const query = 'SELECT * FROM mixes WHERE owner = ? ORDER BY made DESC, link, number DESC';
		return this.sql.exec<BookedMix>(query, owner).toArray();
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

	/** What to take down, so much at a time: links that a report was found to be right about, and mixes that should have
	ended a while ago. */
	getDue(now: number) {
		const reported = this.sql.exec<{ link: string }>(
			'SELECT DISTINCT link FROM mixes WHERE link IN (SELECT link FROM reports WHERE remove = 1) LIMIT ?',
			atOnce
		);
		const late = this.sql.exec<{ link: string; number: number }>(
			`SELECT link, number FROM mixes WHERE ends < ? AND link NOT IN (SELECT link FROM reports WHERE remove = 1) LIMIT ?`,
			...[now - 2 * hour, atOnce]
		);
		const due: { link: string; number?: number }[] = [...reported.toArray(), ...late.toArray()];
		return due.slice(0, atOnce);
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
		return this.sql.exec<Record<'links' | 'mixes' | 'bytes' | 'reports', number>>(query, ...values).one();
	}

	/** What a network did today. */
	private getToday(network: string) {
		const sums = 'total(mixes) AS mixes, total(bytes) AS bytes, total(reports) AS reports';
		return this.add(`SELECT ${sums} FROM networks WHERE network = ?`, network);
	}

	private getTotals() {
		return this.add('SELECT links, bytes, reports FROM totals');
	}

	private get sql() {
		return this.ctx.storage.sql;
	}
}
