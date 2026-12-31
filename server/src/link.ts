// SPDX-License-Identifier: AGPL-3.0-or-later
// One link: the mixes of a song on it and the listeners' notes, in a small database of its own. Each mix ends by itself,
// on its day, and the link with its last one: then nothing is left of it. Their sounds are files in the bucket. Whoever
// listens to the link (live.ts) is told of each change of what it gives them.

import { retryable } from 'cloudflare:durable-objects';
import { DurableObject } from 'cloudflare:workers';
import { getBarPlace } from '../../src/listen/song.ts';
import { limits } from './limits.ts';
import { LinkNotes, type NoteRow, type Place } from './link-notes.ts';
import { steps } from './link-tables.ts';
import { changesHeader } from './live.ts';
import type { SentNote, SentReply } from './note.ts';
import type { Reason } from './refusal.ts';
import type { SharedSong, Sound } from './song.ts';
import { hasTables, prepareTables } from './tables.ts';

/** What a mix begins with. */
export interface NewMix {
	song: SharedSong;
	sound: Sound;
	/** The name its file is to have in the bucket, which no other mix has. */
	place: string;
	made: number;
	/** Its sound has until then to arrive. */
	until: number;
	ends: number;
}

/** A sound, and the name its file has in the bucket. */
export interface StoredSound extends Sound {
	place: string;
}

/** A link's song as the page shows it, with the mixes that are heard. */
export interface ShownSong {
	title: string;
	ends: number;
	newest: ShownMix;
	/** From the newest of them on. */
	others: ShownMix[];
}

/** A mix as the page shows it, but for its larger part, which is written out as JSON already. */
export interface ShownMix extends Pick<SharedSong, 'version' | 'seconds'> {
	number: number;
	rest: string;
}

type Mix = {
	number: number;
	title: string;
	version: string;
	date: string;
	seconds: number;
	bytes: number;
	sha256: string;
	place: string;
	made: number;
	/** Its sound has until then to arrive. */
	until: number;
	ends: number;
	/** When the desk gave it its place. Until then nobody hears of it. */
	booked: number | null;
	/** When all of its sound was here. */
	ready: number | null;
	/** When it went, if something of it is still to go. */
	over: number | null;
	/** How much is said of it, in bytes. */
	size: number;
};
/** All of that. The larger part of a mix only its page needs. */
const facts = `number, title, version, date, seconds, bytes, sha256, place, made, until, ends, booked, ready, over,
	octet_length(rest) AS size`;

type LinkRow = { id: string; owner: string; last: number; changes: number };

const tenMinutes = 10 * 60_000;
const hour = 60 * 60_000;

export class Link extends DurableObject<Env> {
	private readonly notes = new LinkNotes(() => this.sql);
	/** The last of what it does to its mixes. */
	private work: Promise<unknown> = Promise.resolve();

	static {
		// Asked twice, each does what it does once.
		const { begin, addMix, beginSound, finishSound, getState, getSound, getSong, end } = this.prototype;
		retryable(begin, addMix, beginSound, finishSound, getState, getSound, getSong, end);
		const { getNotes, putNote, removeNote, tickNote, putReply, removeReply } = this.prototype;
		retryable(getNotes, putNote, removeNote, tickNote, putReply, removeReply);
	}

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		// One that was never made, or is gone, has no tables, and gets none: whoever tries addresses leaves nothing behind.
		if (hasTables(ctx.storage)) prepareTables(ctx.storage, steps);
	}

	//==============================================================================
	// Its mixes.

	/** Begins the link with its first mix, if the desk has a place for it. Its owner is who has the key with this SHA-256.
	Says the mix's number. */
	async begin(id: string, owner: string, mix: NewMix, address: string, most: number) {
		return this.inTurn(() => {
			prepareTables(this.ctx.storage, steps);
			this.sql.exec('INSERT OR IGNORE INTO link (one, id, owner) VALUES (1, ?, ?)', id, owner);
			return this.takePlace({ id, owner }, mix, address, most);
		});
	}

	/** Adds one more mix, for the link's owner, if the desk has a place for it. Says its number. */
	async addMix(owner: string, mix: NewMix, address: string, most: number) {
		return this.inTurn(async () => {
			const link = this.readOwn(owner);
			return typeof link === 'string' ? link : this.takePlace(link, mix, address, most);
		});
	}

	/** The mix is there before its place is taken: whatever breaks off in between, its end gives the place back. */
	private async takePlace(
		{ id, owner }: Pick<LinkRow, 'id' | 'owner'>,
		{ song, sound, place, made, until, ends }: NewMix,
		address: string,
		most: number
	) {
		const { title, version, seconds, ...rest } = song;
		// Asked twice, as after an answer that got lost, it is the same mix.
		if (!this.readMixes().some((mix) => mix.place === place))
			this.ctx.storage.transactionSync(() => {
				this.sql.exec('UPDATE link SET last = last + 1');
				this.sql.exec(
					`INSERT INTO mixes (number, title, version, date, seconds, bytes, sha256, place, made, until, ends, rest)
					VALUES ((SELECT last FROM link), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					...[title, version.name, version.date, seconds, sound.bytes, sound.sha256, place, made, until, ends],
					JSON.stringify(rest)
				);
			});
		const mix = this.readMixes().find((mix) => mix.place === place);
		if (!mix || mix.over !== null) return 'not_found' satisfies Reason;
		await this.setClock();
		const { number } = mix;
		const booked = { link: id, number, owner, title, version: version.name, bytes: sound.bytes, made, ends };
		const refused = await this.desk.book(booked, address, most);
		if (refused) {
			this.sql.exec('DELETE FROM mixes WHERE number = ?', number);
			if (this.readMixes().length === 0) await this.forget();
			return refused;
		}
		this.sql.exec('UPDATE mixes SET booked = ? WHERE number = ?', Date.now(), number);
		// Whatever becomes of one that it takes the place of, it is there itself.
		await this.settle().catch(console.error);
		return number;
	}

	/** Says which sound is to arrive for a mix, and whether it is here already. */
	beginSound(owner: string, number: number) {
		const link = this.readOwn(owner);
		if (typeof link === 'string') return link;
		const mix = this.readLiving().find((mix) => mix.number === number);
		if (!mix) return 'not_found' satisfies Reason;
		const { bytes, sha256, place, seconds, ends, ready } = mix;
		return { bytes, sha256, place, seconds, ends, isHere: ready !== null };
	}

	/** A mix's sound is here, and listeners hear it. Says whether there still is such a mix. */
	async finishSound(number: number) {
		return this.inTurn(async () => {
			const mix = this.readMixes().find((mix) => mix.number === number);
			if (!mix || mix.over !== null) return false;
			if (mix.ready === null)
				this.change(() => this.sql.exec('UPDATE mixes SET ready = ? WHERE number = ?', Date.now(), number));
			// It is heard, whatever becomes of those that make room for it.
			await this.settle().catch(console.error);
			return true;
		});
	}

	/** Takes the link down, or only this mix of it: for its owner, if one is named. */
	async end(owner?: string, number?: number) {
		return this.inTurn(async () => {
			const link = owner === undefined ? this.readLink() : this.readOwn(owner);
			if (!link) return 'not_found' satisfies Reason;
			if (typeof link === 'string') return link;
			const going = this.readMixes().filter((mix) => number === undefined || mix.number === number);
			// For its owner a mix is gone at once. The server itself sees to it that nothing of it stays.
			const isGone = owner !== undefined && going.every(({ over }) => over !== null);
			if (going.length === 0 || isGone) return 'not_found' satisfies Reason;
			await this.settle(going);
			return undefined;
		});
	}

	/** A mix's day has come, or its sound never came, or something of one couldn't go before. Where this fails, Cloudflare
	rings once more soon. */
	override async alarm() {
		await this.inTurn(async () => {
			if (!this.readLink() || (await this.settle())) return;
			throw new Error('The clock couldn’t be set for the mixes that are left.');
		});
	}

	/** Lets go of these mixes and of those that are due: at once for everyone who opens the link, and what can't go now goes
	in ten minutes. If a mix's sound never arrived, it may be on its way still, and its request may break off once it is
	stored: something of the mix stays for an hour, to delete that too. Says whether the clock is set for what is left. */
	private async settle(going: Mix[] = []) {
		const now = Date.now();
		const mixes = this.readMixes();
		const numbers = new Set([...going, ...findDue(mixes, now)].map(({ number }) => number));
		const leaving = mixes.filter(({ number, over }) => over !== null || numbers.has(number));
		let isWritten = true;
		if (leaving.length > 0) {
			try {
				const isNew = leaving.filter(({ over }) => over === null);
				if (isNew.length > 0)
					this.change(() => {
						for (const { number } of isNew)
							this.sql.exec("UPDATE mixes SET over = ?, rest = '' WHERE number = ?", now, number);
					});
				await this.ctx.storage.setAlarm(now + tenMinutes);
			} catch (error) {
				// A database without room takes nothing more, but what is in it can still be deleted.
				console.error(error);
				isWritten = false;
			}
			await this.env.SONGS.delete(leaving.map(({ place }) => place));
			const { id } = this.readLink() ?? {};
			if (id) await this.desk.release(id, leaving.map(({ number }) => number));
			for (const { number, ready, over } of leaving)
				if (ready !== null || !isWritten || (over ?? now) + hour <= now)
					this.sql.exec('DELETE FROM mixes WHERE number = ?', number);
		}
		const left = this.readMixes();
		if (left.length === 0) {
			await this.forget();
			return true;
		}
		// What people wrote goes with the last mix, though something of that has to stay.
		if (left.every(({ over }) => over !== null)) this.notes.removeAll();
		try {
			await this.setClock();
			return true;
		} catch (error) {
			// If it hasn't rung yet, it rings for one that is gone, and nothing is lost by it.
			console.error(error);
			return false;
		}
	}

	/** Sees to it that the next that is due isn't forgotten. */
	private async setClock() {
		const times = this.readMixes().map(({ ready, over, until, ends }) => {
			if (over !== null) return over + hour;
			return ready === null ? until : ends;
		});
		await this.ctx.storage.setAlarm(Math.min(...times));
	}

	private async forget() {
		this.notes.forget();
		await this.ctx.storage.deleteAll();
	}

	/** Does what waits for the desk or the bucket one after the other, so that each finds the mixes as the last one left
	them. */
	private inTurn<T>(work: () => Promise<T>) {
		const done = this.work.then(work);
		this.work = done.catch(() => {});
		return done;
	}

	//==============================================================================
	// What its owner and its listeners get.

	/** How it stands with the link and each of its mixes, the newest first, for its owner. */
	getState(owner: string) {
		const link = this.readOwn(owner);
		if (typeof link === 'string') return link;
		const mixes = this.readLiving();
		// One that waits for its sound counts only where there is no other: it may never come.
		const heard = mixes.filter(({ ready }) => ready !== null);
		return {
			ends: getEnd(heard.length > 0 ? heard : mixes),
			...this.notes.count(),
			mixes: mixes.map(({ number, title, version, bytes, made, ends, ready }) => ({
				...{ number, title, version, bytes, made, ends },
				isReady: ready !== null,
			})),
		};
	}

	getSong(): ShownSong | Reason {
		const heard = this.readHeard();
		if (typeof heard === 'string') return heard;
		const show = ({ number, version, date, seconds }: Mix): ShownMix => ({
			...{ number, version: { name: version, date }, seconds },
			rest: this.readRest(number),
		});
		const [newest, ...others] = heard;
		return { title: newest.title, ends: getEnd(heard), newest: show(newest), others: others.map(show) };
	}

	/** Where a mix's sound is, for a listener. */
	getSound(number: number): StoredSound | Reason {
		const mix = this.readLiving().find((mix) => mix.number === number);
		if (!mix || mix.ready === null) return 'not_found';
		return { place: mix.place, bytes: mix.bytes, sha256: mix.sha256 };
	}

	/** All the notes, in the song's order, and which mixes are heard, unless whoever asks has them as they are. The tag says
	which they are. */
	getNotes(reader: string | undefined, known: string | undefined) {
		const heard = this.readHeard();
		if (typeof heard === 'string') return heard;
		const { changes } = this.readLink() ?? {};
		const tag = reader ? `${changes}-${reader.slice(0, 8)}` : String(changes);
		if (tag === known) return { tag };
		const mixes = heard.map(({ number, title, version, made, ends }) => ({ number, title, version, made, ends }));
		return { tag, notes: this.notes.list(reader), mixes };
	}

	/** Adds a note, or changes one of the writer's own. */
	putNote(writer: string, id: string, { mix: number, at, text, name }: SentNote) {
		const heard = this.readHeard();
		if (typeof heard === 'string') return heard;
		const before = this.notes.find(id);
		const isOthers = before ? before.writer !== writer : this.notes.isKeptForAnother(writer, id);
		if (isOthers) return 'not_yours' satisfies Reason;
		// One that stays where it is does so even if its mix has gone.
		const stays = before?.at === at && before.mix === (number ?? heard[0].number);
		const place = stays ? before : this.findPlace(heard, number, at);
		if (!place) return 'bad_request' satisfies Reason;
		const { mix, version, bar } = place;
		// Whoever ticked it off had read this.
		const isRead = before?.mix === mix && before.at === place.at && before.text === text;
		// Asked for twice, as after an answer that got lost, there is nothing new in it.
		if (isRead && before.name === name) return this.notes.show(before, writer);
		if (!(before || this.notes.hasRoomFor(writer)) || !this.hasRoom(id)) return 'too_many' satisfies Reason;
		const done = isRead ? before.done : null;
		const made = before?.made ?? this.notes.getTimeToWrite(id);
		const row = { id, writer, mix, version, at: place.at, bar, text, name, made, done };
		this.change(() => this.notes.write(row));
		return this.notes.show(row, writer);
	}

	/** Takes a note away with its replies, which its writer and the link's owner may. One that isn't there is gone
	already. If its writer did it and sends it again, before they delete another note, it has its replies again. */
	removeNote(who: string, id: string) {
		const owner = this.readLink()?.owner;
		const heard = this.readHeard();
		if (typeof heard === 'string') return heard;
		const note = this.notes.find(id);
		if (!note) return undefined;
		if (who !== note.writer && who !== owner) return 'not_yours' satisfies Reason;
		this.change(() => this.notes.remove(note, who));
		return undefined;
	}

	/** Ticks a note off, or takes its tick away, for the link's owner. */
	tickNote(owner: string, id: string, isDone: boolean) {
		const link = this.readOwn(owner);
		if (typeof link === 'string') return link;
		const note = this.notes.find(id);
		if (!note) return 'not_found' satisfies Reason;
		if ((note.done !== null) === isDone) return this.notes.show(note, owner);
		const row: NoteRow = { ...note, done: isDone ? Date.now() : null };
		this.change(() => this.notes.write(row));
		return this.notes.show(row, owner);
	}

	/** Adds a reply to a note, or changes one of the writer's own, and says how the note is then. Whether it is ticked off
	stays: most say thanks. */
	putReply(writer: string, noteID: string, id: string, { text, name }: SentReply) {
		const heard = this.readHeard();
		if (typeof heard === 'string') return heard;
		const note = this.notes.find(noteID);
		if (!note) return 'note_gone' satisfies Reason;
		const before = this.notes.findReply(noteID, id);
		const isOthers = before ? before.writer !== writer : this.notes.isKeptForAnother(writer, noteID, id);
		if (isOthers) return 'not_yours' satisfies Reason;
		if (before?.text !== text || before.name !== name) {
			const made = before?.made ?? this.notes.getTimeToWrite(noteID, id);
			if (!(before || this.notes.hasRoomForReply(writer)) || !this.hasRoom()) return 'too_many' satisfies Reason;
			const row = { note: noteID, id, writer, text, name, made };
			this.change(() => this.notes.writeReply(row));
		}
		return this.notes.show(note, writer);
	}

	/** Takes a reply away, which its writer and the link's owner may. One that isn't there is gone already. */
	removeReply(who: string, note: string, id: string) {
		const owner = this.readLink()?.owner;
		const heard = this.readHeard();
		if (typeof heard === 'string') return heard;
		const reply = this.notes.findReply(note, id);
		if (!reply) return undefined;
		if (who !== reply.writer && who !== owner) return 'not_yours' satisfies Reason;
		this.change(() => this.notes.removeReply(reply, who));
		return undefined;
	}

	/** Says how often what listeners get has changed, and gives a socket that says so again with each change: Cloudflare has
	the link sleep between those, though somebody listens. */
	override fetch() {
		const link = this.readLink();
		if (!link || this.readHeard() === 'not_found') return new Response(null, { status: 404 });
		if (this.ctx.getWebSockets().length >= limits.listenersPerLink) return new Response(null, { status: 409 });
		const { 0: theirs, 1: own } = new WebSocketPair();
		this.ctx.acceptWebSocket(own);
		return new Response(null, { status: 101, webSocket: theirs, headers: { [changesHeader]: String(link.changes) } });
	}

	/** Where a moment in a mix is. If the mix isn't there anymore, as it may go while someone writes, it is the same moment
	in the newest: nobody's words are lost for that. */
	private findPlace(heard: [Mix, ...Mix[]], number: number | undefined, time: number): Place | undefined {
		const named = heard.find((mix) => mix.number === (number ?? heard[0].number));
		if (named && time > named.seconds) return undefined;
		const mix = named ?? heard[0];
		const at = Math.min(time, mix.seconds);
		return { mix: mix.number, version: mix.version, at, bar: getBarPlace(JSON.parse(this.readRest(mix.number)), at) };
	}

	/** Whether there is room for more in the notes, beside what is said of the mixes. What people deleted gives way, but for
	the note that is to be written, and only where that is enough. */
	private hasRoom(note?: string) {
		const taken = this.readMixes().reduce((sum, { size }) => sum + size, 0);
		const fits = () => this.sql.databaseSize - taken <= limits.notesBytes;
		if (fits()) return true;
		const removed = this.notes.listRemoved(note);
		if (removed.length === 0) return false;
		const isFull = new Error('There is no room for more notes.');
		try {
			this.write(() => {
				this.notes.letGo(removed);
				if (!fits()) throw isFull;
			});
			return true;
		} catch (error) {
			if (error === isFull) return false;
			throw error;
		}
	}

	/** Changes the notes, whole or not at all. */
	private write<Result>(work: () => Result) {
		try {
			return this.ctx.storage.transactionSync(work);
		} catch (error) {
			this.notes.forget();
			throw error;
		}
	}

	/** Changes what listeners get, and tells those who listen that there is something new. */
	private change(work: () => void) {
		this.write(() => {
			work();
			this.sql.exec('UPDATE link SET changes = changes + 1');
		});
		const changes = String(this.readLink()?.changes);
		for (const socket of this.ctx.getWebSockets()) {
			try {
				socket.send(changes);
			} catch {
				// Whoever had it is going.
			}
		}
	}

	//==============================================================================

	private get sql() {
		return this.ctx.storage.sql;
	}

	private get desk() {
		return this.env.DESK.getByName('desk');
	}

	private readLink() {
		if (!hasTables(this.ctx.storage)) return undefined;
		return this.sql.exec<LinkRow>('SELECT id, owner, last, changes FROM link').toArray()[0];
	}

	/** The link, if it is this owner's, or why not. It is over once none of its mixes is heard or on its way. */
	private readOwn(owner: string) {
		const link = this.readLink();
		if (!link || this.readLiving().length === 0) return 'not_found' satisfies Reason;
		return link.owner === owner ? link : ('not_yours' satisfies Reason);
	}

	/** Its mixes, the newest first, and those of which something is still to go. */
	private readMixes() {
		if (!hasTables(this.ctx.storage)) return [];
		return this.sql.exec<Mix>(`SELECT ${facts} FROM mixes ORDER BY number DESC`).toArray();
	}

	/** Those that are heard or on their way. */
	private readLiving() {
		const now = Date.now();
		return this.readMixes().filter((mix) => mix.booked !== null && mix.over === null && now < getDueTime(mix));
	}

	/** Those that are heard: only with one can a listener open the link. Or why there is none: it is over, or was never
	heard, or it goes on in a while, as a new mix is on its way. */
	private readHeard(): [Mix, ...Mix[]] | Reason {
		const living = this.readLiving();
		const [newest, ...others] = living.filter(({ ready }) => ready !== null);
		if (newest) return [newest, ...others];
		return living.some(({ number }) => number > 1) ? 'try_again' : 'not_found';
	}

	/** What is said of a mix besides, as JSON. */
	private readRest(number: number) {
		return this.sql.exec<{ rest: string }>('SELECT rest FROM mixes WHERE number = ?', number).one().rest;
	}
}

/** When a mix goes by itself. */
function getDueTime({ ready, until, ends }: Mix) {
	return ready === null ? until : ends;
}

/** Which of these mixes have to go: those whose time is over, of those that wait for their sound all but the newest, and
of those that are heard the oldest, if there are too many or too much is said of them. */
function findDue(mixes: Mix[], now: number) {
	const there = mixes.filter(({ over }) => over === null);
	const isOver = (mix: Mix) => getDueTime(mix) <= now;
	const waiting = there.filter((mix) => mix.booked !== null && mix.ready === null && !isOver(mix));
	const heard = there.filter((mix) => mix.ready !== null && !isOver(mix));
	let size = 0;
	const isTooMany = (mix: Mix, index: number) => {
		size += mix.size;
		return index >= limits.mixesPerLink || size > limits.mixBytes;
	};
	return [...there.filter(isOver), ...waiting.slice(1), ...heard.filter(isTooMany)];
}

function getEnd(mixes: Mix[]) {
	return Math.max(...mixes.map(({ ends }) => ends));
}
