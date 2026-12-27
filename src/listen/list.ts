// SPDX-License-Identifier: AGPL-3.0-or-later
// All the notes on a listening page (src/pages/listen.astro, at #notes), in the song's order and by its sections, for
// whoever made the song to go through. A press on a note plays the song from there, as do the buttons for the next one and
// the one before, and the list goes along with the song. What was deleted or cancelled is there too, to have back.

import { sort, type Note } from './notes';
import { clone, find, reducedMotion, setAttribute } from './page';
import { clampTime, describeBar, formatExactTime, getBarAt, getSectionAt, type Section, type Song } from './song';

/** The bars a note stays lit for once the song has come to it, where no other follows it sooner. */
export const barsLit = 4;
/** How many bars the song may go on from the open note before the next one is the next from where the song is. */
const barsOpen = 16;
/** How long the list may take to a note it goes to, in milliseconds. */
const goingTime = 1000;

/** What can be done with a note where it shows. */
export interface NoteActions {
	/** Plays the song from there. */
	hear: (note: Note) => void;
	edit: (note: Note) => void;
	remove: (note: Note) => void;
	/** Has something offered no more. */
	putAway: (offer: Offer) => void;
}

/** Something to have back: the note that was deleted last, or what was cancelled last. It is where a note would be. */
export interface Offer extends Pick<Note, 'at' | 'made' | 'name'> {
	kind: 'removed' | 'unsaved';
	/** The note it is a change to, if any. */
	id?: string;
	/** What happened to it. */
	text: string;
	haveBack: () => void;
}

/** A note as it shows, in the list or alone. */
export function makeNote(note: Note, song: Song, actions: NoteActions) {
	const element = clone('#note');
	const at = formatExactTime(note.at);
	const bar = getBarAt(song, note.at);
	const version = note.version === song.version.name ? '' : note.version;
	const time = find('.time', element);
	time.textContent = at;
	time.ariaLabel = `Play from ${at}, ${describeBar(song, bar)}`;
	time.addEventListener('click', () => actions.hear(note));
	// So that the space bar goes on playing and stopping the song.
	time.addEventListener('mousedown', (event) => event.preventDefault());
	find('.bar', element).textContent = `Bar ${bar}`;
	find('.text', element).textContent = note.text;
	find('.name', element).textContent = [note.name, version].filter(Boolean).join(' · ');
	const edit = find('.edit', element);
	edit.ariaLabel = `Edit the note at ${at}`;
	edit.addEventListener('click', () => actions.edit(note));
	const remove = find('.delete', element);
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
	/** Whose notes show, if not everyone's. */
	private name: string | undefined;
	/** The note that is open, by its ID: the one pressed last. */
	private open: string | undefined;
	/** Where the song is, in seconds, and the moment whose notes are lit. */
	private seconds = 0;
	private lit: number | undefined;
	/** The reader's place: the row they were last at, by its ID, or none at the start. And when the list last went there. */
	private place: string | undefined;
	private wentAt = -Infinity;

	constructor(
		private readonly song: Song,
		private readonly actions: NoteActions
	) {
		for (const [button, by] of [[this.previous, -1], [this.next, 1]] as const) {
			button.addEventListener('mousedown', (event) => event.preventDefault());
			button.addEventListener('click', () => {
				const note = this.getNext(by);
				if (!note) return;
				actions.hear(note);
				this.reveal(note);
				this.onStep(note);
			});
		}
		// A reader who scrolls doesn't want to be taken there.
		for (const type of ['wheel', 'touchmove'] as const)
			window.addEventListener(type, () => (this.wentAt = -Infinity), { passive: true });
	}

	/** The notes that show: everyone's, or one listener's. */
	get shown() {
		return this.name === undefined ? this.notes : this.notes.filter(({ name }) => name === this.name);
	}

	/** Shows these notes, in the song's order, and what can be had back. */
	show(notes: readonly Note[], offers: readonly Offer[]) {
		this.notes = notes;
		this.offers = offers;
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

	/** Lights the notes the song has just come to, and brings them into view, unless the reader went elsewhere. */
	follow(seconds: number) {
		this.seconds = seconds;
		this.showSteps();
		const lit = this.getLit();
		if (lit?.at === this.lit) return;
		this.lit = lit?.at;
		this.showLit();
		if (!lit) return;
		const isAlong = this.isAlong();
		this.place = getRowID(lit);
		if (isAlong) this.goToPlace();
	}

	/** Brings a note, or something to have back, into view, whoever's notes show. Returns its row. */
	reveal(item: Note | Offer) {
		this.place = getRowID(item);
		if (!this.findPlace()) this.filter(undefined, this.place);
		return this.goToPlace();
	}

	/** Has the list start where the song is. */
	start() {
		const here = this.getHere();
		this.place = here && getRowID(here);
		scrollTo(0, 0);
		this.findPlace()?.scrollIntoView({ block: 'center' });
	}

	//==============================================================================

	private filter(name: string | undefined, place?: string) {
		this.name = name;
		for (const button of this.people.querySelectorAll<HTMLElement>('button'))
			button.setAttribute('aria-pressed', String(button.dataset.name === name));
		this.lit = this.getLit()?.at;
		this.place = place;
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

	private fill() {
		const { actions, name, song } = this;
		const offers = this.offers.filter((offer) => name === undefined || offer.name === name);
		const parts: HTMLElement[] = [];
		let section: Section | undefined;
		for (const item of sort([...this.shown, ...offers])) {
			const its = getSectionAt(song, getBarAt(song, item.at));
			if (parts.length === 0 || its !== section) parts.push(makePart((section = its)));
			const element = 'kind' in item ? makeOffer(item, actions) : makeNote(item, song, actions);
			element.id = getRowID(item);
			const row = document.createElement('li');
			row.append(element);
			find('ol', parts.at(-1)).append(row);
		}
		this.box.replaceChildren(...parts);
		find('#none').hidden = parts.length > 0;
		this.setOpen(this.open);
		this.showLit();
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
		const { shown, song, seconds } = this;
		// One on a longer version of the song may be past the end of this one.
		const last = shown.findLast((note) => clampTime(song, note.at) <= seconds);
		return shown.find(({ at, id }) => id === this.open && at === last?.at) ?? last;
	}

	/** That note, while it is lit. */
	private getLit() {
		const here = this.getHere();
		return here && this.countBarsFrom(here) < barsLit ? here : undefined;
	}

	/** How many bars the song has gone on from a note. */
	private countBarsFrom(note: Note) {
		return getBarAt(this.song, this.seconds) - getBarAt(this.song, note.at);
	}

	/**
	 * The note after the open one, or, for -1, before it. Where none is, or the song has gone far on from it, the one after
	 * where the song is, or before: the last it passed, unless that is still lit.
	 */
	private getNext(by: 1 | -1) {
		const { shown } = this;
		const open = shown.find(({ id }) => id === this.open);
		const here = this.getHere();
		const from = open && Math.abs(this.countBarsFrom(open)) < barsOpen ? open : here;
		if (!from) return by > 0 ? shown[0] : undefined;
		return by < 0 && from !== open && !this.getLit() ? from : shown[shown.indexOf(from) + by];
	}

	private findPlace() {
		return this.place === undefined ? null : document.getElementById(this.place);
	}

	private goToPlace() {
		const row = this.findPlace();
		this.wentAt = performance.now();
		row?.scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
		return row;
	}

	/** Whether the reader is still where the list took them, or on the way there. */
	private isAlong() {
		if (performance.now() - this.wentAt < goingTime) return true;
		if (this.place === undefined) return this.box.getBoundingClientRect().top > 0;
		const row = this.findPlace()?.getBoundingClientRect();
		// One that isn't there anymore was deleted right where the reader is.
		return !row || (row.bottom > 0 && row.top < find('.dock').getBoundingClientRect().top);
	}
}

/** Something to have back has its kind for an ID: there is one of each. */
function getRowID(item: Note | Offer) {
	return 'kind' in item ? item.kind : `note-${item.id}`;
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
