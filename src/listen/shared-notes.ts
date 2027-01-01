// SPDX-License-Identifier: AGPL-3.0-or-later
// The notes on a song that came by a link, with the replies to them: the sharing server has them (server/), and everyone
// with the link sees them all, moments after they were written. What a listener writes, changes or deletes stays in their
// browser until the server has it, so that neither a lost connection nor a page closed too soon loses any of it.

import { LiveChanges } from './live';
import { findMoment, getLook, hasWords, isPlace, keep, makePlace, readKept, sort } from './notes';
import type { Note, NoteKeeper, Place, Reply } from './notes';
import type { Mix, Song } from './song';

/** A note, wherever it is in the mix that plays. */
type Written = Omit<Note, 'at' | 'replies'>;

/** What there is of a note, or of a reply with what its note is about. One that was deleted has nothing. */
interface Item {
	note?: Written;
	reply?: Reply;
	place?: Place;
}

/** Items, by their notes' IDs, and those of replies by "<note>/<reply>". */
type Items = Map<string, Item>;

/** What the server says of a note and of a reply instead of whether it is another's. */
type Told<T> = Omit<T, 'isOthers'> & { isMine: boolean };

/** What the server answers: the notes, and which mixes the song has. */
interface Answer {
	notes: (Told<Omit<Written, 'place'>> & Place & { replies: Told<Reply>[] })[];
	mixes: Pick<Mix, 'number'>[];
}

/** What the server answers where a link has no room for more, and to a reply whose note is gone. */
const noRoom = 409;
const noNote = 410;

/** How often the page asks for the others' notes where the server doesn't tell of them (live.ts), and for how long after
its listener last did something. */
const askEvery = 30_000;
const askFor = 10 * 60_000;
/** How long the server may take to answer, and how long the page waits before it tries again, at first and at most. */
const answerTime = 20_000;
const firstWait = 2000;
const longestWait = 60_000;

export class SharedNotes implements NoteKeeper {
	onChange = () => {};
	onSong = (_song: Song) => {};
	onLost = (_note: Pick<Note, 'id' | 'place'>, _reply: Reply) => {};
	readonly keptAs: string;
	/** Whether the server has said which there are. */
	isLoaded = false;
	readonly takesReplies = true;

	private notes: readonly Note[] = [];
	/** What the server has, and by its own word which state of the link that is. */
	private known: Items = new Map();
	private tag = '';
	/** The song's mixes, by their numbers: those the page has, and those there are by the server's last word. */
	private had: readonly number[];
	private there: readonly number[];
	/** What was changed and it doesn't know yet, the oldest first, and whether the browser keeps that for every tab. */
	private changes: Items = new Map();
	private areKept = true;
	/** What it wouldn't take as it is, and what it answered. */
	private readonly refused = new Map<string, number>();

	/** What says that notes are this listener's: made in the browser with their first one, and for this link alone. */
	private key: string | undefined;
	private readonly keyName: string;

	/** Tells of what changes while the page shows, and how often the link has changed by that. */
	private readonly live: LiveChanges;
	private heard = 0;
	private isAsking = false;
	/** How often another tab has told what it did. */
	private told = 0;
	/** How many tries have failed since the last that didn't, and whether the link has ended. */
	private fails = 0;
	private hasEnded = false;
	private timer: ReturnType<typeof setTimeout> | undefined;
	/** Whether it is time to ask again, which waits for someone to be there, and when someone last was. */
	private isDue = false;
	private usedAt = performance.now();

	constructor(
		song: Song,
		/** The one that plays. */
		private mix: Mix,
		/** Where the server has the song. */
		private readonly address: string
	) {
		this.keptAs = `phazite-unsent-${song.id}`;
		this.keyName = `phazite-key-${song.id}`;
		this.had = this.there = listNumbers(song.mixes);
		this.live = new LiveChanges(song.id);
		this.live.onHeard = (changes) => {
			this.heard = changes;
			if (this.isBehind()) this.ask();
		};
		this.readChanges();
		this.arrange();

		for (const event of ['pointerdown', 'pointermove', 'keydown', 'visibilitychange'])
			document.addEventListener(event, () => this.use(), { capture: true, passive: true });
		window.addEventListener('online', () => this.ask());
		this.listen();
		this.ask();
	}

	getAll() {
		return this.notes;
	}

	find(id: string | undefined) {
		return this.notes.find((note) => note.id === id);
	}

	put({ at, replies, ...note }: Note) {
		const before = this.known.get(note.id)?.note?.place;
		const isKept = before?.mix === note.place.mix && before.at === note.place.at;
		// The server has one that is new about a mix that is gone at the same time in the newest, which may be another bar.
		if (!isKept && !this.had.includes(note.place.mix))
			note.place = makePlace(this.mix, findMoment(this.mix, note.place));
		this.change(note.id, { note });
	}

	remove(id: string) {
		this.change(id, {});
	}

	putReply({ id, place }: Pick<Note, 'id' | 'place'>, reply: Reply) {
		this.change(`${id}/${reply.id}`, { reply, place });
	}

	removeReply(note: string, id: string) {
		this.change(`${note}/${id}`, {});
	}

	takeMix(mix: Mix) {
		this.mix = mix;
		this.arrange();
	}

	look() {
		this.ask();
	}

	/** Takes up what another tab did: it changed a note, or the server has what it had changed. */
	read() {
		this.told += 1;
		this.readChanges();
		this.arrange();
		// That tab sends its own.
		this.plan(firstWait);
	}

	describe() {
		const warn = (text: string) => ({ text, isWarning: true });
		if (this.hasEnded) return warn('This link has ended, so no more notes are sent. Copy them to keep them.');
		const refusals = [...this.changes.keys()].flatMap((id) => this.refused.get(id) ?? []);
		if (refusals.includes(noRoom)) return warn('This link has no room for more. Copy your notes to send them.');
		if (refusals.length > 0) return warn('Not all your changes can be sent. Copy your notes to keep them.');
		if (this.fails > 1 && this.changes.size > 0)
			return warn('Your last changes aren’t sent yet. Keep this page open, and they will be.');
		if (this.fails > 1 && !this.isLoaded) return warn('The notes haven’t loaded yet. This page keeps trying.');
		return { text: 'Everyone with the link sees your notes.', isWarning: false };
	}

	//==============================================================================
	// What isn't sent yet.

	private change(id: string, change: Item) {
		this.readChanges();
		// As the newest, after what was changed before it: a reply to a note is after that.
		this.changes.delete(id);
		this.changes.set(id, change);
		this.refused.delete(id);
		this.keepChanges();
		this.arrange();
		this.ask();
	}

	/** Reads what the browser keeps. What another tab took out of that, the server has. */
	private readChanges() {
		if (!this.areKept) return;
		const before = this.changes;
		const kept = Object.entries(readKept<Record<string, Item | null>>(this.keptAs) ?? {});
		this.changes = new Map(kept.filter(isItem));
		for (const [id, change] of before) if (!this.changes.has(id)) this.settle(id, change);
	}

	private keepChanges() {
		this.areKept = keep(this.keptAs, this.changes.size > 0 ? Object.fromEntries(this.changes) : undefined);
	}

	/** The server has this now, or something else instead, and needs to be told no more, unless it was changed again since:
	then this says no. */
	private finish(id: string, change: Item, has = change) {
		this.readChanges();
		if (!this.isStill(id, change)) return false;
		this.changes.delete(id);
		this.keepChanges();
		this.settle(id, has);
		return true;
	}

	/** Whether this is what waits to be sent, and nothing newer. */
	private isStill(id: string, change: Item) {
		return JSON.stringify(this.changes.get(id)) === JSON.stringify(change);
	}

	private settle(id: string, item: Item) {
		if (item.note ?? item.reply) this.known.set(id, item);
		else this.known.delete(id);
	}

	/** Puts together what shows: what the server has, but for what was changed since. */
	private arrange() {
		const notes = new Map<string, Note & { replies: Reply[] }>();
		const replies: [string, Reply][] = [];
		for (const [id, { note, reply }] of new Map([...this.known, ...this.changes])) {
			if (note) notes.set(id, { ...note, at: findMoment(this.mix, note.place), replies: [] });
			if (reply) replies.push([id, reply]);
		}
		for (const [id, reply] of replies) notes.get(id.slice(0, id.indexOf('/')))?.replies.push(reply);
		for (const note of notes.values()) note.replies.sort((a, b) => a.made - b.made);
		this.notes = sort([...notes.values()]);
	}

	//==============================================================================
	// The server.

	/** Sends what isn't sent, and asks for everyone's notes: at once, or right after what is on its way. */
	private async ask() {
		if (this.isAsking || this.hasEnded) return;
		this.isAsking = true;
		this.isDue = false;
		clearTimeout(this.timer);
		const before = this.getSeen();
		try {
			do {
				// Everyone's notes come also where one's own don't get there.
				const failure = await this.sendAll().catch((error: Error) => error);
				await this.receive();
				await this.receiveSong();
				if (failure) throw failure;
			} while (this.getNext() || this.isBehind());
			this.fails = 0;
		} catch {
			this.fails += 1;
		}
		this.isAsking = false;
		this.arrange();
		if (this.getSeen() !== before) this.onChange();
		this.listen();
		this.plan(this.fails > 0 ? Math.min(firstWait * 2 ** (this.fails - 1), longestWait) : askEvery);
	}

	private async sendAll() {
		// Another tab may have sent some while this page was left, and it wasn't told as its listener came back.
		this.readChanges();
		for (let next = this.getNext(); next; next = this.getNext()) await this.send(...next);
	}

	/** The change that goes to the server next. */
	private getNext() {
		return this.hasEnded ? undefined : [...this.changes].find(([id]) => !this.refused.has(id));
	}

	private async send(id: string, change: Item) {
		this.key ??= this.readKey() ?? this.makeKey();
		const [note = '', reply] = id.split('/');
		const words = change.note ?? change.reply;
		const { mix, at } = change.note?.place ?? {};
		const body = words && JSON.stringify({ mix, at, stem: change.note?.stem, text: words.text, name: words.name });
		const method = words ? 'PUT' : 'DELETE';
		// It goes on its way even if the page closes.
		const path = `/notes/${note}${reply ? `/replies/${reply}` : ''}`;
		const { status } = await this.request(path, { method, body, keepalive: true });
		if (status < 300) this.finish(id, change);
		// Its note may be on its way still, if it was changed since the reply was written.
		else if (status === noNote && change.reply && change.place && !this.changes.get(note)?.note) {
			if (this.finish(id, change, {})) {
				this.arrange();
				this.onLost({ id: note, place: change.place }, change.reply);
			}
		} else if (this.isStill(id, change)) this.refused.set(id, status);
	}

	private async receive(): Promise<void> {
		if (this.hasEnded) return;
		this.key ??= this.readKey();
		const { told, heard } = this;
		const { status, tag, body } = await this.request('/notes', { headers: { 'If-None-Match': this.tag } });
		// What was on its way as another tab told of a change may be older than that.
		if (told !== this.told) return this.receive();
		if (status !== 200 && status !== 304 && status !== 404) throw new Error(`The server answered ${status}.`);
		// Whatever the answer's tag says, nothing newer is to be had until the server tells of it.
		if (heard === this.heard) this.heard = 0;
		if (status !== 200) return;
		const { notes, mixes } = body as Answer;
		this.known = new Map();
		for (const { mix, version, at, bar, isMine, replies, ...note } of notes) {
			const place = { mix, version, at, bar };
			this.known.set(note.id, { note: { ...note, place, isOthers: !isMine } });
			for (const { isMine, ...reply } of replies)
				this.known.set(`${note.id}/${reply.id}`, { reply: { ...reply, isOthers: !isMine }, place });
		}
		this.there = listNumbers(mixes);
		this.tag = tag;
		this.isLoaded = true;
		// There may be room now for what it wouldn't take.
		this.refused.clear();
	}

	/** Whether the link has changed since the server gave the notes, by its own word. */
	private isBehind() {
		return this.heard > Number(/\d+/.exec(this.tag)?.[0] ?? 0);
	}

	/** Asks for the song, if it has other mixes than the page. */
	private async receiveSong() {
		if (this.hasEnded || this.there.join() === this.had.join()) return;
		const { status, body } = await this.request('/song', {});
		if (status === 404) return;
		if (status !== 200) throw new Error(`The server answered ${status}.`);
		const song = body as Song;
		this.had = listNumbers(song.mixes);
		this.onSong(song);
	}

	/** Asks the server. No answer of its own is an error, and so is one that a later try may not get. */
	private async request(path: string, { headers, ...options }: RequestInit) {
		const key = this.key && { Authorization: `Bearer ${this.key}` };
		const signal = AbortSignal.timeout(answerTime);
		const asked = fetch(this.address + path, { ...options, headers: { ...headers, ...key }, signal, cache: 'no-store' });
		// WebKit ends none that was on its way as the page was left, not even by that signal, once its listener is back.
		const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('No answer came.')), answerTime));
		const answer = await Promise.race([asked.then(readAnswer), late]);
		if (answer.status === 429 || answer.status >= 500) throw new Error(`The server answered ${answer.status}.`);
		this.hasEnded = answer.status === 404;
		return answer;
	}

	private readKey() {
		const key = readKept<unknown>(this.keyName);
		return typeof key === 'string' && /^[\w-]{43}$/.test(key) ? key : undefined;
	}

	/** 32 random bytes, as they can go into a header: base64url. */
	private makeKey() {
		const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
		const letters = key.replaceAll('+', '-').replaceAll('/', '_').replace('=', '');
		keep(this.keyName, letters);
		return letters;
	}

	/** Has the server tell of what changes for as long as there is someone to see it. */
	private listen() {
		if (this.isUsed() && !this.hasEnded) this.live.open();
		else this.live.close();
	}

	/** Asks again after a while, if anyone is there by then or something waits to be sent. Where the server tells of each
	change, there is nothing to ask for. */
	private plan(wait: number) {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.listen();
			if (this.live.isOn && this.fails === 0 && !this.getNext() && !this.isBehind()) return this.plan(askEvery);
			this.isDue = true;
			if (this.getNext() || this.isUsed()) this.ask();
		}, wait);
	}

	private isUsed() {
		return !document.hidden && performance.now() - this.usedAt < askFor;
	}

	/** Someone is there. */
	private use() {
		this.usedAt = performance.now();
		this.listen();
		if (this.isDue && !document.hidden) this.ask();
	}

	/** What of all this shows on the page. */
	private getSeen() {
		return JSON.stringify([this.notes.map(getLook), this.describe(), this.isLoaded]);
	}
}

/** Reads an answer to its end. One with something else than the server writes comes from in between, and is an error. */
async function readAnswer(response: Response) {
	const text = await response.text();
	const body: unknown = text ? JSON.parse(text) : undefined;
	return { status: response.status, tag: response.headers.get('ETag') ?? '', body };
}

/** Whether something that the browser kept is what there is of a note or a reply. */
function isItem(entry: [string, Item | null]): entry is [string, Item] {
	const [, item] = entry;
	if (!item) return false;
	const { note, reply, place } = item;
	return (!note || (hasWords(note) && isPlace(note.place))) && (!reply || (hasWords(reply) && isPlace(place)));
}

function listNumbers(mixes: readonly Pick<Mix, 'number'>[]) {
	return mixes.map(({ number }) => number);
}
