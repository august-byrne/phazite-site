// SPDX-License-Identifier: AGPL-3.0-or-later
// The replies to the notes on a listening page (ListeningPage.astro). Under a note show those to it, the oldest first, a
// form for each that is being written, and what was deleted or cancelled, to have back. What is written stays in the
// browser until it is sent, also where the note it is to is gone by then.

import { isPlace, keep, keptName, makeID, readKept, type Note, type NoteKeeper, type Place, type Reply } from './notes';
import { makeOffer, type Offer } from './offer';
import { clone, find, setText, showEachIn, takeKeys, type Shown } from './page';

/** A note that is replied to. */
type To = Pick<Note, 'id' | 'place'>;

/** A reply being written: a new one, or one there is, again. */
export interface Draft extends Pick<Reply, 'id' | 'text' | 'name'> {
	/** The note it is to, by its ID, and what that is about. */
	note: string;
	place: Place;
	/** Whether its listener cancelled it, and can have it back in the tab where they did. */
	isCancelled?: boolean;
	/** Whether it was sent and couldn't be taken, as its note was gone: every tab offers it then. */
	isLost?: boolean;
}

/** What shows under a note: a reply, a form for one, or what can be had back. */
type Row = ReplyRow | FormRow | OfferRow;
type ReplyRow = RowBase & { reply: Reply };
type FormRow = RowBase & { draft: Draft };
type OfferRow = RowBase & { offer: Offer };

interface RowBase {
	to: To;
	id: string;
	/** When it was written. */
	made: number;
}

export class Replies {
	/** Called once a listener has done something with one: that is to show, and the keyboard goes on at this part of its note.
	What there is to say goes with it. */
	onAct = (_note: string, _part: string, _said?: string) => {};

	/** Under which name the browser keeps those being written, for every tab with the song: read() takes up what others did. */
	readonly keptAs: string;
	/** Those being written in this tab, and those it cancelled. */
	private drafts: readonly Draft[];
	/** What the browser kept when this tab looked last, by getName(). */
	private kept: ReadonlyMap<string, Draft>;
	/** The one that was deleted last. */
	private removed: { to: To; reply: Reply } | undefined;

	constructor(
		private readonly notes: NoteKeeper,
		songID: string
	) {
		this.keptAs = `phazite-replies-${songID}`;
		this.kept = this.readDrafts();
		this.drafts = [...this.kept.values()].map((draft) => ({ ...draft }));
	}

	/** Whether notes can be replied to. */
	get areTaken() {
		return this.notes.takesReplies;
	}

	/** Of those being written, the one that was begun last. */
	get last() {
		return this.drafts.findLast(({ isCancelled }) => !isCancelled);
	}

	/** Those that were being written to notes that are gone, or couldn't be sent for that. */
	get lost() {
		if (!this.notes.isLoaded) return [];
		const all = new Map([...this.kept].filter(([, { isLost }]) => isLost));
		for (const draft of this.drafts) if (!draft.isCancelled) all.set(getName(draft), draft);
		return [...all.values()].filter((draft) => this.isWritten(draft) && !this.notes.find(draft.note));
	}

	/** Whether the form for one to this note is open. */
	isWriting(note: string | undefined) {
		return this.drafts.some((draft) => draft.note === note && !draft.isCancelled);
	}

	/** Takes up what another tab did with those that are being written here, too: it wrote on, or sent one, say. */
	read() {
		const before = this.kept;
		this.kept = this.readDrafts();
		this.drafts = this.drafts.filter((draft) => {
			const then = before.get(getName(draft));
			// What was written here since is newer.
			if (then ? !saysTheSame(draft, then) : this.isWritten(draft)) return true;
			this.takeWords(draft);
			return !then || this.kept.has(getName(draft));
		});
	}

	/** Opens the form for one to a note: a new one, or one there is. */
	write({ id: note, place }: To, reply?: Reply) {
		this.read();
		const isIt = (draft: Draft) => draft.note === note && (reply ? draft.id === reply.id : !this.find(draft));
		const { id = makeID(), text = '', name = readKept<string>(keptName) ?? '' } = reply ?? {};
		this.goOn(this.drafts.find(isIt) ?? { note, place, id, text, name });
	}

	/** Has this one be written on. */
	goOn(draft: Draft) {
		this.read();
		// What another tab has of it is newer than what was cancelled here, or than the reply it is of.
		if (draft.isCancelled || !this.drafts.includes(draft)) this.takeWords(draft);
		draft.isCancelled = false;
		this.drafts = [...this.drafts.filter((other) => other !== draft), draft];
		this.keepDrafts();
		this.onAct(draft.note, getPart(draft.id, 'textarea'));
	}

	/** Has one that couldn't be sent, as its note is gone, be written again. */
	takeBack({ id: note, place }: To, { id, text, name }: Reply) {
		this.read();
		const draft = { note, place, id, text, name, isLost: true };
		const others = this.drafts.filter((other) => !isSame(other, draft) || !other.isCancelled);
		// What its listener is just writing in its place, here or in another tab, is newer.
		const isNewer = this.kept.has(getName(draft)) || others.some((other) => isSame(other, draft));
		this.drafts = isNewer ? others : [...others, draft];
		this.keepDrafts();
	}

	/** Closes this one's form for good, in every tab. */
	drop(draft: Draft) {
		this.close(draft);
		this.keepDrafts(draft);
	}

	/** Closes the forms that nothing is written in, but for this note's. Says whether there were any. */
	leave(note: string | undefined) {
		const left = this.drafts.filter((draft) => draft.note !== note && !this.isWritten(draft));
		for (const draft of left) this.close(draft);
		return left.length > 0;
	}

	/** Shows what there is under a note, in its list. */
	makeList(list: HTMLElement): Shown<Note> {
		let rows: ReadonlyMap<string, Shown<Row>> = new Map();
		return {
			element: list,
			show: (note) => {
				rows = showEachIn(list, this.getRows(note), rows, getKey, (row) => this.makeRow(row));
				list.hidden = rows.size === 0;
			},
		};
	}

	//==============================================================================

	/** What shows under a note, in order: a reply that is written again is where it was, and a new one is last. */
	private getRows(to: Note): Row[] {
		const { replies = [] } = to;
		const rows: Row[] = [];
		const drafts = this.drafts.filter(({ note }) => note === to.id);
		for (const reply of replies) {
			const { id, made } = reply;
			if (!drafts.some((draft) => draft.id === id && !draft.isCancelled)) rows.push({ to, id, made, reply });
		}
		const { removed } = this;
		// It may be there again: from another tab, say.
		if (removed?.to.id === to.id && !replies.some(({ id }) => id === removed.reply.id))
			rows.push({ to, id: 'removed', made: removed.reply.made, offer: this.offerRemoved(removed) });
		for (const draft of drafts) {
			const { id, isCancelled } = draft;
			const made = this.find(draft)?.made ?? Infinity;
			rows.push({ to, id, made, ...(isCancelled ? { offer: this.offerCancelled(draft) } : { draft }) });
		}
		return rows.sort((a, b) => (a.made === b.made ? 0 : a.made - b.made));
	}

	private makeRow(row: Row) {
		const view: Shown<Row> =
			'reply' in row ? this.makeReply(row) : 'draft' in row ? this.makeForm(row) : makeOfferRow(row);
		view.element.dataset.id = row.id;
		return view;
	}

	private makeReply(row: ReplyRow): Shown<ReplyRow> {
		const element = clone('#reply');
		const edit = find('.edit', element);
		const remove = find('.delete', element);
		edit.addEventListener('click', () => this.write(row.to, row.reply));
		remove.addEventListener('click', () => this.remove(row.to, row.reply));
		return {
			element,
			show(now) {
				row = now;
				const { text, name, isFromOwner, isOthers } = row.reply;
				setText(find('.text', element), text);
				setText(find('.name', element), name);
				find('.creator', element).hidden = !isFromOwner;
				edit.hidden = remove.hidden = isOthers ?? false;
			},
		};
	}

	private makeForm({ draft }: FormRow): Shown<FormRow> {
		const element = clone('#reply-form');
		const form = find<HTMLFormElement>('form', element);
		const text = find<HTMLTextAreaElement>('textarea', form);
		const name = find<HTMLInputElement>('input', form);
		// Whose it was, once it is gone.
		Object.assign(form.dataset, { note: draft.note, reply: draft.id });
		form.addEventListener('input', () => {
			draft.text = text.value;
			draft.name = name.value;
			this.keepDrafts();
		});
		form.addEventListener('submit', (event) => {
			event.preventDefault();
			this.send(draft);
		});
		takeKeys(
			form,
			() => this.send(draft),
			() => this.cancel(draft)
		);
		find('.cancel', form).addEventListener('click', () => this.cancel(draft));
		return {
			element,
			show: (now) => {
				({ draft } = now);
				// It may have been written on in the page's other view, which has a form of its own for it.
				if (text.value !== draft.text) text.value = draft.text;
				if (name.value !== draft.name) name.value = draft.name;
				setText(find('[type=submit]', form), this.find(draft) ? 'Save' : 'Send');
			},
		};
	}

	/** The reply that a draft is of, if there is one. */
	private find({ note, id }: Draft) {
		return this.notes.find(note)?.replies?.find((reply) => reply.id === id);
	}

	/** Whether a form holds something its listener wrote and hasn't sent. */
	private isWritten(draft: Draft) {
		const before = this.find(draft);
		const text = draft.text.trim();
		return before ? text !== before.text || draft.name.trim() !== before.name : text !== '';
	}

	/** Has this one show in this tab no more. What another has of it stays. */
	private close(draft: Draft) {
		this.drafts = this.drafts.filter((other) => !isSame(other, draft));
	}

	/** Gives a draft the words that the browser keeps of it, if any. */
	private takeWords(draft: Draft) {
		const { text, name } = this.kept.get(getName(draft)) ?? draft;
		Object.assign(draft, { text, name });
	}

	/** Keeps what is written in the forms as it is, in case the page closes, and for every tab, but nothing of one that is
	over. */
	private keepDrafts(over?: Draft) {
		this.read();
		const kept = new Map(this.kept);
		if (over) kept.delete(getName(over));
		for (const draft of this.drafts.filter(({ isCancelled }) => !isCancelled)) {
			const before = kept.get(getName(draft));
			const isWritten = this.isWritten(draft);
			// Another tab wrote that, for which it is something new.
			if (!isWritten && before && saysTheSame(draft, before)) continue;
			// As the last: in the order in which they were begun.
			kept.delete(getName(draft));
			if (isWritten) kept.set(getName(draft), { ...draft });
		}
		if (keep(this.keptAs, kept.size > 0 ? [...kept.values()] : undefined)) this.kept = kept;
	}

	private readDrafts(): ReadonlyMap<string, Draft> {
		const kept = readKept<unknown>(this.keptAs);
		return new Map(Array.isArray(kept) ? kept.filter(isDraft).map((draft) => [getName(draft), draft]) : []);
	}

	private send(draft: Draft) {
		const { id, note, place } = draft;
		const text = draft.text.trim();
		const name = draft.name.trim();
		if (!text) return this.goOn(draft);
		const before = this.find(draft);
		// By this browser's clock it may be older than one it is after.
		const times = (this.notes.find(note)?.replies ?? []).map(({ made }) => made + 1);
		const made = before?.made ?? Math.max(Date.now(), ...times);
		this.notes.putReply({ id: note, place }, { ...before, id, text, name, made });
		keep(keptName, name);
		this.drop(draft);
		this.onAct(note, before ? getPart(id, '.edit') : '.reply', before ? 'Reply saved.' : 'Reply added.');
	}

	private cancel(draft: Draft) {
		const { id, note } = draft;
		if (this.isWritten(draft)) {
			draft.isCancelled = true;
			this.keepDrafts(draft);
			this.onAct(note, getPart(id, '.offer .link'), this.offerCancelled(draft).text);
		} else {
			this.close(draft);
			this.onAct(note, this.find(draft) ? getPart(id, '.edit') : '.reply');
		}
	}

	private offerCancelled(draft: Draft): Offer {
		return {
			text: this.find(draft) ? 'Change to the reply not saved.' : 'Reply not sent.',
			haveBack: () => this.goOn(draft),
			putAway: () => {
				this.close(draft);
				this.onAct(draft.note, '.reply');
			},
		};
	}

	private remove({ id, place }: To, reply: Reply) {
		this.notes.removeReply(id, reply.id);
		// A change to it that was cancelled is of no use now.
		this.close({ note: id, place, ...reply });
		this.removed = { to: { id, place }, reply };
		this.onAct(id, getPart('removed', '.link'), this.offerRemoved(this.removed).text);
	}

	private offerRemoved({ to, reply }: { to: To; reply: Reply }): Offer {
		const isOver = (part: string) => {
			this.removed = undefined;
			this.onAct(to.id, part);
		};
		return {
			text: 'Reply deleted.',
			haveBack: () => {
				this.notes.putReply(to, reply);
				isOver(getPart(reply.id, '.edit'));
			},
			putAway: () => isOver('.reply'),
		};
	}
}

function makeOfferRow({ offer }: OfferRow): Shown<OfferRow> {
	const view = makeOffer(offer);
	const element = document.createElement('li');
	element.append(view.element);
	return { element, show: ({ offer }) => view.show(offer) };
}

/** Under which name a draft is the same in every tab. */
function getName({ note, id }: Draft) {
	return `${note}/${id}`;
}

function isSame(a: Draft, b: Draft) {
	return getName(a) === getName(b);
}

function saysTheSame(a: Draft, b: Draft) {
	return a.text === b.text && a.name === b.name;
}

/** Says which row on the page an item under a note has: the same while it is the same kind of thing. */
function getKey(row: Row) {
	return `${'reply' in row ? 'reply' : 'draft' in row ? 'form' : 'offer'} ${row.id}`;
}

/** Where a part of a row under a note is. */
function getPart(id: string, part: string) {
	return `[data-id="${CSS.escape(id)}"] ${part}`;
}

function isDraft(value: unknown): value is Draft {
	const draft = value as Draft | null;
	const texts = [draft?.id, draft?.note, draft?.text, draft?.name];
	return texts.every((text) => typeof text === 'string') && isPlace(draft?.place);
}
