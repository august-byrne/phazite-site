// SPDX-License-Identifier: AGPL-3.0-or-later
// The server on a Cloudflare that fails, for faults.test.js and hangup.test.js. While there is a file "broken" in the
// bucket, no link hears of its place, none that can be heard says how it stands, none deletes its sound, and each takes a
// second to say that its sound is here. While there is one named "full", a link that ends finds its database full. For a
// request with the header "X-Unreadable", the bucket reads nothing. The desk is always far away, and each link counts
// what its database reads.

import server, { Desk as WholeDesk, Link as WholeLink } from '../src/index.ts';

const pause = (time) => new Promise((go) => setTimeout(go, time));

export default {
	...server,
	fetch(request, env, ctx) {
		const { SONGS } = env;
		const get = () => Promise.reject(new Error('The bucket reads nothing.'));
		const unreadable = { put: SONGS.put.bind(SONGS), delete: SONGS.delete.bind(SONGS), get };
		return server.fetch(request, request.headers.has('X-Unreadable') ? { ...env, SONGS: unreadable } : env, ctx);
	},
};

export class Desk extends WholeDesk {
	async book(...link) {
		const reason = await super.book(...link);
		await pause(100);
		// The place is taken, but nobody hears of it.
		if (await this.env.SONGS.head('broken')) throw new Error('The desk is broken.');
		return reason;
	}
}

export class Link extends WholeLink {
	cursors = [];

	constructor(ctx, env) {
		const { SONGS } = env;
		const has = async (name) => !!(await SONGS.head(name));
		const remove = async (name) => {
			if (await has('broken')) throw new Error('The bucket is broken.');
			return SONGS.delete(name);
		};
		super(ctx, { ...env, SONGS: { delete: remove } });
		this.has = has;
	}

	get sql() {
		const { sql } = this.ctx.storage;
		const exec = (query, ...values) => {
			if (this.isFull && /^\s*(INSERT|UPDATE)/.test(query)) throw new Error('database or disk is full: SQLITE_FULL');
			const cursor = sql.exec(query, ...values);
			this.cursors.push(cursor);
			return cursor;
		};
		return { exec, databaseSize: sql.databaseSize };
	}

	/** How many rows its database read since it was asked last. */
	countRows() {
		return this.cursors.splice(0).reduce((sum, { rowsRead }) => sum + rowsRead, 0);
	}

	async getState(owner) {
		const state = super.getState(owner);
		if (state.isReady && (await this.has('broken'))) throw new Error('The link is broken.');
		return state;
	}

	async finishSound() {
		if (await this.has('broken')) await pause(1000);
		return super.finishSound();
	}

	async end(...owner) {
		this.isFull = await this.has('full');
		return super.end(...owner);
	}

	/** Does what the clock does once its time has come. */
	async ring() {
		return { at: await this.ctx.storage.getAlarm(), done: await this.alarm() };
	}
}
