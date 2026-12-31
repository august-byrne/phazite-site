// SPDX-License-Identifier: AGPL-3.0-or-later
// The server on a Cloudflare that fails, for faults.test.js and hangup.test.js. While there is a file "broken" in the
// bucket, no link hears of its place, none that can be heard says how it stands, none deletes its sound, and each takes a
// second to say that its sound is here. While there is one named "stuck", no sound is deleted, and all else goes well.
// While there is one named "full", a link that ends finds its database full, so that its clock can't be set either, and
// while there is one named "crowded", there is room there for a note or a reply, but not to count it. For a request with
// the header "X-Unreadable", the bucket reads nothing. The desk is always far away, each link counts what its database
// reads, and they are counted as they begin. One can be made to fail as someone wants to listen, or to break down.

import server, { Desk as WholeDesk, Link as WholeLink } from '../src/index.ts';

export { Crashes, Usage } from '../src/index.ts';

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

let begun = 0;

export class Link extends WholeLink {
	cursors = [];

	constructor(ctx, env) {
		const { SONGS } = env;
		const has = async (name) => !!(await SONGS.head(name));
		const remove = async (name) => {
			if ((await has('broken')) || (await has('stuck'))) throw new Error('The bucket is broken.');
			return SONGS.delete(name);
		};
		super(ctx, { ...env, SONGS: { delete: remove } });
		this.has = has;
		const setAlarm = ctx.storage.setAlarm.bind(ctx.storage);
		ctx.storage.setAlarm = async (time) => {
			if (this.isFull) throw new Error('database or disk is full: SQLITE_FULL');
			return setAlarm(time);
		};
	}

	get sql() {
		const { sql } = this.ctx.storage;
		const exec = (query, ...values) => {
			const isTooMuch = this.isFull ? /^\s*(INSERT|UPDATE)/ : /^\s*UPDATE link/;
			if ((this.isFull || this.isCrowded) && isTooMuch.test(query))
				throw new Error('database or disk is full: SQLITE_FULL');
			const cursor = sql.exec(query, ...values);
			this.cursors.push(cursor);
			return cursor;
		};
		return { exec, databaseSize: sql.databaseSize };
	}

	async begin(...mix) {
		++begun;
		return super.begin(...mix);
	}

	/** How many links began, with a database each. */
	countBegun() {
		return begun;
	}

	/** How many rows its database read since it was asked last. */
	countRows() {
		return this.cursors.splice(0).reduce((sum, { rowsRead }) => sum + rowsRead, 0);
	}

	async getState(owner) {
		const state = super.getState(owner);
		if (state.mixes?.[0].isReady && (await this.has('broken'))) throw new Error('The link is broken.');
		return state;
	}

	async finishSound(...mix) {
		if (await this.has('broken')) await pause(1000);
		return super.finishSound(...mix);
	}

	async putNote(...note) {
		this.isCrowded = await this.has('crowded');
		return super.putNote(...note);
	}

	async putReply(...reply) {
		this.isCrowded = await this.has('crowded');
		return super.putReply(...reply);
	}

	async fetch(...request) {
		if (this.isMute) throw new Error('The link is broken.');
		return super.fetch(...request);
	}

	/** Has it fail from now on as someone wants to listen. */
	failToTell() {
		this.isMute = true;
	}

	/** Has it end as if the computer it runs on did. */
	breakDown() {
		this.ctx.abort('The link broke down.');
	}

	/** Has so many more listen, whom nobody else has. */
	openSockets(count) {
		for (let number = 0; number < count; ++number) this.ctx.acceptWebSocket(new WebSocketPair()[1]);
	}

	/** How many listen. */
	countSockets() {
		return this.ctx.getWebSockets().length;
	}

	async end(...mix) {
		this.isFull = await this.has('full');
		return super.end(...mix);
	}

	/** Does what the clock does once its time has come. */
	async ring() {
		this.isFull = await this.has('full');
		return { at: await this.ctx.storage.getAlarm(), done: await this.alarm() };
	}
}
