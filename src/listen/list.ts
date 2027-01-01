// SPDX-License-Identifier: AGPL-3.0-or-later
// All the notes on a listening page (ListeningPage.astro, at #notes), in the song's order and by its sections, for
// whoever made the song to go through, with the replies to each. A press on a note plays the song from there, as do the
// buttons for the next one and the one before, and the list goes along with the song. What was deleted or cancelled is there
// too, to have back.

import { describeWriter, sort, type Note } from './notes';
import { makeOffer, type Offer } from './offer';
import { bringIntoView, clone, find, reducedMotion, setAttribute, setChildren, setText, showEach, showEachIn } from './page';
import type { Shown } from './page';
import type { Player } from './player';
import type { Replies } from './replies';
import { clampTime, describeBar, formatExactTime, getBarAt, getSectionAt, type Mix, type Section } from './song';

/** The bars a note stays lit for once the song has come to it, where no other follows it sooner. */
export const barsLit = 4;
/** How long after the page last scrolled it is at rest, in milliseconds. */
export const restTime = 200;

/** What can be done with a note where it shows. */
export interface NoteActions {
	/** Plays the song from there. */
	hear: (note: Note) => void;
	edit: (note: Note) => void;
	remove: (note: Note) => void;
}

/** The note that was deleted last, what was written of one and cancelled, or a reply to one that is gone, to have back. It is
where that was. */
export interface NoteOffer extends Offer, Pick<Note, 'id' | 'place' | 'at' | 'made' | 'name'> {
	kind: 'removed' | 'unsaved' | 'lost';
}

/** One listener, by the name on their notes, or, without that, all of them. */
interface Person {
	name?: string;
}

/** A note as it shows while a mix plays, in the list or alone, with the replies to it. */
export function makeNote(note: Note, player: Player, actions: NoteActions, replies: Replies): Shown<Note> {
	const element = clone('#note');
	const time = find('.time', element);
	const reply = find('.reply', element);
	const edit = find('.edit', element);
	const remove = find('.delete', element);
	const under = replies.makeList(find('.replies', element));
	time.addEventListener('click', () => actions.hear(note));
	// So that the space bar goes on playing and stopping the song.
	time.addEventListener('mousedown', (event) => event.preventDefault());
	reply.addEventListener('click', () => replies.write(note));
	edit.addEventListener('click', () => actions.edit(note));
	remove.addEventListener('click', () => actions.remove(note));
	return {
		element,
		show(now) {
			note = now;
			const { mix } = player;
			const { stem = '', isDone = false, isOthers = false } = note;
			const at = formatExactTime(note.at);
			const bar = getBarAt(mix, note.at);
			setText(time, at);
			setAttribute(time, 'aria-label', `Play from ${at}, ${describeBar(mix, bar)}`);
			setText(find('.bar', element), `Bar ${bar}`);
			setText(find('.text', element), note.text);
			setText(find('.about', element), stem);
			setText(find('.name', element), describeWriter(note, mix));
			element.classList.toggle('done', isDone);
			find('.tick', element).hidden = !isDone;
			reply.hidden = !replies.areTaken;
			setAttribute(reply, 'aria-label', `Reply to the note at ${at}`);
			edit.hidden = remove.hidden = isOthers;
			setAttribute(edit, 'aria-label', `Edit the note at ${at}`);
			setAttribute(remove, 'aria-label', `Delete the note at ${at}`);
			under.show(note);
		},
	};
}

export class NoteList {
	/** Called when other listeners' notes show. */
	onFilter = () => {};
	/** Called when the listener went to the next note or the one before. */
	onStep = (_note: Note) => {};

	private readonly box = find('#list');
	private readonly people = find('#people');
	private readonly previous = find('#previous');
	private readonly next = find('#next');

	private notes: readonly Note[] = [];
	private offers: readonly NoteOffer[] = [];
	/** The mix that the rows are for: the one that plays, since the last show(). */
	private mix: Mix;
	/** The rows there are, by their IDs, and the parts they are in. */
	private rows: ReadonlyMap<string, Shown<Note | NoteOffer>> = new Map();
	private parts = new Map<Section | undefined, HTMLElement>();
	/** Whose notes show, if not everyone's, and the buttons to choose that. */
	private name: string | undefined;
	private persons: ReadonlyMap<string, Shown<Person>> = new Map();
	/** The note that is open, by its ID: the one pressed last. */
	private open: string | undefined;
	/** Where the song is, in seconds, and the moment whose notes are lit. */
	private seconds = 0;
	private lit: number | undefined;
	/** The note the list is at, by its ID: the one the song passed last, or none before the first. */
	private place: string | undefined;
	/** When the page last scrolled. */
	private scrolledAt = -restTime;

	constructor(
		private readonly player: Player,
		private readonly actions: NoteActions,
		private readonly replies: Replies
	) {
		this.mix = player.mix;
		for (const [button, by] of [[this.previous, -1], [this.next, 1]] as const) {
			button.addEventListener('mousedown', (event) => event.preventDefault());
			button.addEventListener('click', () => {
				const note = this.getNext(by);
				if (!note) return;
				actions.hear(note);
				this.goToSong();
				this.onStep(note);
			});
		}
		window.addEventListener('scroll', () => (this.scrolledAt = performance.now()), { passive: true });
	}

	/** Whether the page still moves: its reader scrolls it, or it goes along with the song. */
	get isMoving() {
		return performance.now() - this.scrolledAt < restTime;
	}

	/** Whether it shows where the song is, and goes along from there: not from a reply that is being written. */
	get isWithSong() {
		return !this.box.querySelector('form:focus-within') && isInView(this.findPlace());
	}

	/** The notes that show: everyone's, or one listener's. */
	get shown() {
		return this.name === undefined ? this.notes : this.notes.filter(({ name }) => name === this.name);
	}

	/** Shows these notes, in the song's order, and what can be had back. */
	show(notes: readonly Note[], offers: readonly NoteOffer[]) {
		this.notes = notes;
		this.offers = offers;
		if (this.mix !== this.player.mix) this.takeMix();
		const names = [...new Set(notes.map(({ name }) => name))];
		if (this.name !== undefined && !names.includes(this.name)) this.name = undefined;
		this.people.hidden = names.length < 2;
		const persons: Person[] = [{}, ...names.map((name) => ({ name }))];
		this.persons = showEachIn(this.people, persons, this.persons, getPersonKey, (person) => this.makePerson(person));
		this.fill();
	}

	/** Opens a note, or none. */
	setOpen(id: string | undefined) {
		this.open = id;
		for (const row of this.box.querySelectorAll('.note')) row.classList.toggle('open', row.id === `note-${id}`);
		this.showSteps();
	}

	/** Lights the notes the song has just come to, and goes along with it, unless the reader went elsewhere. */
	follow(seconds: number) {
		this.seconds = seconds;
		this.showSteps();
		const lit = this.getLit()?.at;
		if (lit !== this.lit) {
			this.lit = lit;
			this.showLit();
		}
		const here = this.getHere()?.id;
		// Where the reader is shows once the page is at rest.
		if (here === this.place || this.isMoving) return;
		if (this.isWithSong) this.goToSong();
		else this.place = here;
	}

	/** Goes to where the song is, wherever the reader was, and along with it from there. */
	goToSong() {
		this.place = this.getHere()?.id;
		goTo(this.findPlace());
		this.scrolledAt = performance.now();
	}

	/** Brings a note, or something to have back, into view, whoever's notes show. Returns its row. */
	reveal(item: Note | NoteOffer) {
		const id = getRowID(item);
		if (!document.getElementById(id)) this.filter(undefined);
		return goTo(document.getElementById(id));
	}

	/** Has the list start where the reader was, this far down, or else where the song is: from the top before its first note. */
	start(wasAt?: number) {
		this.place = this.getHere()?.id;
		scrollTo(0, wasAt ?? 0);
		if (wasAt === undefined && this.place) this.findPlace()?.scrollIntoView({ block: 'center' });
	}

	/** Makes a change to the list, and has what the reader has before them, there or elsewhere, stay where it is: the form
	they write in, above all. */
	keepPlace(change: () => void) {
		const before = scrollY;
		const top = find('header').getBoundingClientRect().bottom;
		const form = document.activeElement?.closest('form');
		const places = [...(form ? [form] : []), ...this.box.querySelectorAll('.note')]
			.map((element) => ({ element, box: element.getBoundingClientRect() }))
			.filter(({ box }) => box.bottom > top);
		change();
		// The first may be gone.
		const place = places.find(({ element }) => element.isConnected);
		// At the very top the list starts, whatever is new there.
		if (place && (before > 0 || place.element === form))
			scrollBy(0, place.element.getBoundingClientRect().top - place.box.top);
		else scrollTo(0, before);
	}

	//==============================================================================

	private filter(name: string | undefined) {
		this.name = name;
		for (const { element } of this.persons.values())
			setAttribute(element, 'aria-pressed', String(element.dataset.name === name));
		this.lit = this.getLit()?.at;
		this.fill();
		this.onFilter();
	}

	/** A button that shows one listener's notes, or everyone's. */
	private makePerson({ name }: Person): Shown<Person> {
		const element = clone('#person');
		if (name !== undefined) element.dataset.name = name;
		find('.name', element).textContent = name === undefined ? 'All' : name || 'No name';
		element.addEventListener('click', () => this.filter(name));
		return {
			element,
			show: () => {
				const { length } = this.notes.filter((note) => name === undefined || note.name === name);
				setText(find('.count', element), String(length));
				setAttribute(element, 'aria-pressed', String(this.name === name));
			},
		};
	}

	/** Takes in the mix that plays now, with sections of its own. */
	private takeMix() {
		this.mix = this.player.mix;
		this.parts = new Map();
		this.seconds = this.player.seconds;
	}

	/** Puts the rows there. Each that was there before stays, whatever its reader does with it just then. */
	private fill() {
		const { mix, name } = this;
		const offers = this.offers.filter((offer) => name === undefined || offer.name === name);
		const items = sort([...this.shown, ...offers]);
		this.rows = showEach(items, this.rows, getRowID, (item) => this.makeRow(item));
		const inPart = new Map<Section | undefined, HTMLElement[]>();
		for (const item of items) {
			const section = getSectionAt(mix, getBarAt(mix, item.at));
			const row = this.rows.get(getRowID(item)) as Shown<typeof item>;
			inPart.set(section, [...(inPart.get(section) ?? []), row.element]);
		}
		const before = this.parts;
		this.parts = new Map([...inPart.keys()].map((section) => [section, before.get(section) ?? makePart(section)]));
		for (const [section, part] of this.parts) setChildren(find('ol', part), inPart.get(section) ?? []);
		setChildren(this.box, [...this.parts.values()]);
		this.place = this.getHere()?.id;
		this.setOpen(this.open);
		this.showLit();
	}

	private makeRow(item: Note | NoteOffer): Shown<Note | NoteOffer> {
		const { actions, player, replies } = this;
		const view: Shown<typeof item> = 'kind' in item ? makeOffer(item) : makeNote(item, player, actions, replies);
		view.element.id = getRowID(item);
		const element = document.createElement('li');
		element.append(view.element);
		return { element, show: (item) => view.show(item) };
	}

	private showLit() {
		for (const note of this.shown) {
			const row = find(`#${CSS.escape(getRowID(note))}`);
			row.classList.toggle('heard', note.at === this.lit);
			setAttribute(find('.time', row), 'aria-current', String(note.at === this.lit));
		}
	}

	/** Buttons that lead nowhere say so, but keep the keyboard. */
	private showSteps() {
		setAttribute(this.previous, 'aria-disabled', String(!this.getNext(-1)));
		setAttribute(this.next, 'aria-disabled', String(!this.getNext(1)));
	}

	/** The note the song is at or passed last. Of some at the same moment, the one that is open, or else the last. */
	private getHere() {
		const { mix, seconds, shown } = this;
		// One at the song's very end is where the last can be heard.
		const getTime = ({ at }: Note) => clampTime(mix, at);
		const last = shown.findLast((note) => getTime(note) <= seconds);
		return last && (shown.find((note) => note.id === this.open && getTime(note) === getTime(last)) ?? last);
	}

	/** That note, while it is lit. */
	private getLit() {
		const here = this.getHere();
		return here && this.countBarsFrom(here) < barsLit ? here : undefined;
	}

	/** How many bars the song has gone on from a note. */
	private countBarsFrom(note: Note) {
		return getBarAt(this.mix, this.seconds) - getBarAt(this.mix, note.at);
	}

	/**
	 * The note after the open one, or, for -1, before it. Where none is, or the song has gone on from it for as long as a note
	 * stays lit, the one after where the song is, or before: the last it passed, unless that is still lit.
	 */
	private getNext(by: 1 | -1) {
		const { shown } = this;
		const open = shown.find(({ id }) => id === this.open);
		const from = open && Math.abs(this.countBarsFrom(open)) < barsLit ? open : this.getHere();
		if (!from) return by > 0 ? shown[0] : undefined;
		return by < 0 && from !== open && !this.getLit() ? from : shown[shown.indexOf(from) + by];
	}

	/** The row the list is at: before the first note, that one's. */
	private findPlace() {
		return this.place ? document.getElementById(`note-${this.place}`) : this.box.querySelector<HTMLElement>('.note');
	}
}

/** A row's ID. What was deleted has the same, whichever note that was: there is one of it. */
export function getRowID(item: Note | NoteOffer) {
	if (!('kind' in item)) return `note-${item.id}`;
	return item.kind === 'removed' ? 'removed' : `${item.kind}-${item.id}`;
}

function getPersonKey({ name }: Person) {
	return name === undefined ? 'all' : `name ${name}`;
}

function isInView(row: HTMLElement | null) {
	const box = row?.getBoundingClientRect();
	return box !== undefined && box.bottom > 0 && box.top < find('.dock').getBoundingClientRect().top;
}

function goTo(row: HTMLElement | null) {
	if (row) bringIntoView(row, reducedMotion.matches ? 'auto' : 'smooth');
	return row;
}

/** A section of the song with room for its notes, or, in a song without any, just that. */
function makePart(section?: Section) {
	const part = clone('#part');
	const title = find('h2', part);
	if (section) {
		title.textContent = section.name;
		part.style.setProperty('--colour', `var(--section-${section.colour})`);
	} else title.remove();
	return part;
}
