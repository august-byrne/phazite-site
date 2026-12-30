// SPDX-License-Identifier: AGPL-3.0-or-later
// All the notes on a listening page (ListeningPage.astro, at #notes), in the song's order and by its sections, for
// whoever made the song to go through. A press on a note plays the song from there, as do the buttons for the next one and
// the one before, and the list goes along with the song. What was deleted or cancelled is there too, to have back.

import { describeWriter, getLook, sort, type Note } from './notes';
import { clone, find, reducedMotion, setAttribute, setChildren } from './page';
import type { Player } from './player';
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
	/** Has something offered no more. */
	putAway: (offer: Offer) => void;
}

/** Something to have back: the note that was deleted last, or what was written of one and cancelled. It is where that was. */
export interface Offer extends Pick<Note, 'id' | 'place' | 'at' | 'made' | 'name'> {
	kind: 'removed' | 'unsaved';
	/** What happened to it. */
	readonly text: string;
	haveBack: () => void;
}

/** A note as it shows while a mix plays, in the list or alone. */
export function makeNote(note: Note, mix: Mix, actions: NoteActions) {
	const element = clone('#note');
	const at = formatExactTime(note.at);
	const bar = getBarAt(mix, note.at);
	const time = find('.time', element);
	time.textContent = at;
	time.ariaLabel = `Play from ${at}, ${describeBar(mix, bar)}`;
	time.addEventListener('click', () => actions.hear(note));
	// So that the space bar goes on playing and stopping the song.
	time.addEventListener('mousedown', (event) => event.preventDefault());
	find('.bar', element).textContent = `Bar ${bar}`;
	find('.text', element).textContent = note.text;
	find('.name', element).textContent = describeWriter(note, mix);
	if (note.isDone) element.classList.add('done');
	else find('.tick', element).remove();
	const edit = find('.edit', element);
	const remove = find('.delete', element);
	if (note.isOthers) {
		edit.remove();
		remove.remove();
	}
	edit.ariaLabel = `Edit the note at ${at}`;
	edit.addEventListener('click', () => actions.edit(note));
	remove.ariaLabel = `Delete the note at ${at}`;
	remove.addEventListener('click', () => actions.remove(note));
	return element;
}

export function makeOffer(offer: Offer, actions: NoteActions) {
	const element = clone('#offer');
	find('span', element).textContent = offer.text;
	find('.link', element).addEventListener('click', offer.haveBack);
	find('.close', element).addEventListener('click', () => actions.putAway(offer));
	return element;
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
	private offers: readonly Offer[] = [];
	/** The mix that the rows are for: the one that plays, since the last show(). */
	private mix: Mix;
	/** The rows there are, by their IDs, each with what it shows, and the parts they are in. */
	private rows = new Map<string, { shows: string | Offer; element: HTMLElement }>();
	private parts = new Map<Section | undefined, HTMLElement>();
	/** Whose notes show, if not everyone's. */
	private name: string | undefined;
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
		private readonly actions: NoteActions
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

	/** Whether it shows where the song is, and goes along from there. */
	get isWithSong() {
		return isInView(this.findPlace());
	}

	/** The notes that show: everyone's, or one listener's. */
	get shown() {
		return this.name === undefined ? this.notes : this.notes.filter(({ name }) => name === this.name);
	}

	/** Shows these notes, in the song's order, and what can be had back. */
	show(notes: readonly Note[], offers: readonly Offer[]) {
		this.notes = notes;
		this.offers = offers;
		if (this.mix !== this.player.mix) this.takeMix();
		const names = [...new Set(notes.map(({ name }) => name))];
		if (this.name !== undefined && !names.includes(this.name)) this.name = undefined;
		this.people.hidden = names.length < 2;
		this.people.replaceChildren(this.makePerson('All'), ...names.map((name) => this.makePerson(name || 'No name', name)));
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
		bringIntoView(this.findPlace());
		this.scrolledAt = performance.now();
	}

	/** Brings a note, or something to have back, into view, whoever's notes show. Returns its row. */
	reveal(item: Note | Offer) {
		const id = getRowID(item);
		if (!document.getElementById(id)) this.filter(undefined);
		return bringIntoView(document.getElementById(id));
	}

	/** Has the list start where the reader was, this far down, or else where the song is: from the top before its first note. */
	start(wasAt?: number) {
		this.place = this.getHere()?.id;
		scrollTo(0, wasAt ?? 0);
		if (wasAt === undefined && this.place) this.findPlace()?.scrollIntoView({ block: 'center' });
	}

	/** Makes a change to the list, and has what the reader has before them, there or elsewhere, stay where it is. */
	keepPlace(change: () => void) {
		const before = scrollY;
		const top = find('header').getBoundingClientRect().bottom;
		const places = [...this.box.querySelectorAll('.note')]
			.map((note) => ({ id: note.id, box: note.getBoundingClientRect() }))
			.filter(({ box }) => box.bottom > top);
		change();
		// The first may be gone.
		const row = places.find(({ id }) => document.getElementById(id));
		const now = row && document.getElementById(row.id);
		// At the very top the list starts, whatever is new there.
		if (now && before > 0) scrollBy(0, now.getBoundingClientRect().top - row.box.top);
		else scrollTo(0, before);
	}

	//==============================================================================

	private filter(name: string | undefined) {
		this.name = name;
		for (const button of this.people.querySelectorAll<HTMLElement>('button'))
			button.setAttribute('aria-pressed', String(button.dataset.name === name));
		this.lit = this.getLit()?.at;
		this.fill();
		this.onFilter();
	}

	/** A button that shows one listener's notes, or everyone's. */
	private makePerson(label: string, name?: string) {
		const button = clone('#person');
		const count = name === undefined ? this.notes.length : this.notes.filter((note) => note.name === name).length;
		if (name !== undefined) button.dataset.name = name;
		button.setAttribute('aria-pressed', String(this.name === name));
		find('.name', button).textContent = label;
		find('.count', button).textContent = String(count);
		button.addEventListener('click', () => this.filter(name));
		return button;
	}

	/** Has all rows be made anew, for the mix that plays now: other times and bars, other sections, and other versions named. */
	private takeMix() {
		this.mix = this.player.mix;
		this.rows = new Map();
		this.parts = new Map();
		this.seconds = this.player.seconds;
	}

	/** Puts the rows there. Those that look as before are left alone, whatever their reader does with them just then. */
	private fill() {
		const { mix, name } = this;
		const offers = this.offers.filter((offer) => name === undefined || offer.name === name);
		const before = { rows: this.rows, parts: this.parts };
		this.rows = new Map();
		const inPart = new Map<Section | undefined, HTMLElement[]>();
		for (const item of sort([...this.shown, ...offers])) {
			const id = getRowID(item);
			const shows = describeRow(item);
			const old = before.rows.get(id);
			const row = old?.shows === shows ? old : { shows, element: this.makeRow(item) };
			this.rows.set(id, row);
			const section = getSectionAt(mix, getBarAt(mix, item.at));
			inPart.set(section, [...(inPart.get(section) ?? []), row.element]);
		}
		this.parts = new Map([...inPart.keys()].map((section) => [section, before.parts.get(section) ?? makePart(section)]));
		for (const [section, part] of this.parts) setChildren(find('ol', part), inPart.get(section) ?? []);
		setChildren(this.box, [...this.parts.values()]);
		this.place = this.getHere()?.id;
		this.setOpen(this.open);
		this.showLit();
	}

	private makeRow(item: Note | Offer) {
		const { actions, mix } = this;
		const element = 'kind' in item ? makeOffer(item, actions) : makeNote(item, mix, actions);
		element.id = getRowID(item);
		const row = document.createElement('li');
		row.append(element);
		return row;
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
export function getRowID(item: Note | Offer) {
	if (!('kind' in item)) return `note-${item.id}`;
	return item.kind === 'removed' ? 'removed' : `unsaved-${item.id}`;
}

/** What a row shows. Two alike do the same, but for what can be had back: each of that is like none but itself. */
export function describeRow(item: Note | Offer) {
	return 'kind' in item ? item : getLook(item);
}

function isInView(row: HTMLElement | null) {
	const box = row?.getBoundingClientRect();
	return box !== undefined && box.bottom > 0 && box.top < find('.dock').getBoundingClientRect().top;
}

function bringIntoView(row: HTMLElement | null) {
	row?.scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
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
