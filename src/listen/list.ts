// SPDX-License-Identifier: AGPL-3.0-or-later
// All the notes on a listening page (src/pages/listen.astro, at #notes), in the song's order and by its sections, for
// whoever made the song to go through. A press on a note plays the song from there, as do the buttons for the next one and
// the one before, and the list goes along with the song.

import type { Note } from './notes';
import { clone, find, reducedMotion, setAttribute } from './page';
import { clampTime, describeBar, formatExactTime, getBarAt, getSectionAt, type Section, type Song } from './song';

/** The bars a note stays lit for once the song has come to it, where no other follows it sooner. */
export const barsLit = 4;

/** What can be done with a note where it shows. */
export interface NoteActions {
	/** Plays the song from there. */
	hear: (note: Note) => void;
	edit: (note: Note) => void;
	remove: (note: Note) => void;
	/** Has one back that was deleted. */
	putBack: (note: Note) => void;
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

/** What shows for something the listener can have back: what happened to it, with a button for that. */
export function makeOffer(text: string, haveBack: () => void) {
	const element = clone('#offer');
	find('span', element).textContent = text;
	find('button', element).addEventListener('click', haveBack);
	return element;
}

export class NoteList {
	/** Called when other listeners' notes show. */
	onFilter = () => {};

	private readonly box = find('#list');
	private readonly people = find('#people');
	private readonly previous = find('#previous');
	private readonly next = find('#next');

	private notes: readonly Note[] = [];
	private removed: Note | undefined;
	/** Whose notes show, if not everyone's. */
	private name: string | undefined;
	/** The note that is open, by its ID: the one pressed last. */
	private open: string | undefined;
	/** Where the song is, in seconds, the moment whose notes are lit, and the note that was lit last, by its ID. */
	private seconds = 0;
	private lit: number | undefined;
	private last: string | undefined;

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
			});
		}
	}

	/** The notes that show: everyone's, or one listener's. */
	get shown() {
		return this.name === undefined ? this.notes : this.notes.filter(({ name }) => name === this.name);
	}

	/** Shows these notes, in the song's order, and, where it was, what was deleted last. */
	show(notes: readonly Note[], removed?: Note) {
		this.notes = notes;
		this.removed = removed;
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
		const here = this.getHere();
		const lit = here && this.isNear(here) ? here.at : undefined;
		if (lit === this.lit) return;
		this.lit = lit;
		this.light();
		if (!here || lit === undefined) return;
		const isAlong = this.isInView(this.last);
		this.last = here.id;
		if (isAlong) this.scrollTo(here);
	}

	/** Brings a note into view, whoever's notes show. */
	reveal(note: Note) {
		if (!this.shown.some(({ id }) => id === note.id)) this.filter(undefined);
		this.last = note.id;
		this.scrollTo(note);
	}

	/** Has the list start where the song is. */
	start() {
		const here = this.getHere();
		this.last = here?.id;
		scrollTo(0, 0);
		if (here) this.findRow(here.id)?.scrollIntoView({ block: 'center' });
	}

	findRow(id: string) {
		return document.getElementById(`note-${id}`);
	}

	//==============================================================================

	private filter(name: string | undefined) {
		this.name = name;
		for (const button of this.people.querySelectorAll<HTMLElement>('button'))
			button.setAttribute('aria-pressed', String(button.dataset.name === name));
		this.fill();
		this.follow(this.seconds);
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
		const { actions, name, removed, song } = this;
		const isGone = removed && (name === undefined || removed.name === name);
		const notes = isGone ? [...this.shown, removed].sort((a, b) => a.at - b.at || a.made - b.made) : this.shown;
		const parts: HTMLElement[] = [];
		let section: Section | undefined;
		for (const note of notes) {
			const its = getSectionAt(song, getBarAt(song, note.at));
			if (parts.length === 0 || its !== section) parts.push(makePart((section = its)));
			const row = document.createElement('li');
			if (note === removed) {
				row.id = 'removed';
				row.append(makeOffer('Note deleted.', () => actions.putBack(note)));
			} else {
				const element = makeNote(note, song, actions);
				element.id = `note-${note.id}`;
				row.append(element);
			}
			find('ol', parts.at(-1)).append(row);
		}
		this.box.replaceChildren(...parts);
		find('#none').hidden = notes.length > 0;
		this.setOpen(this.open);
		this.light();
	}

	private light() {
		for (const { at, id } of this.shown) this.findRow(id)?.classList.toggle('heard', at === this.lit);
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

	/** Whether the song is still where a note is lit. */
	private isNear(note: Note) {
		return getBarAt(this.song, this.seconds) - getBarAt(this.song, note.at) < barsLit;
	}

	/** The note after the one the song is at, or, for -1, before it, which is that one itself once it isn't lit anymore. */
	private getNext(by: 1 | -1) {
		const { shown } = this;
		const here = this.getHere();
		if (!here) return by > 0 ? shown[0] : undefined;
		return by < 0 && !this.isNear(here) ? here : shown[shown.indexOf(here) + by];
	}

	private scrollTo(note: Note) {
		this.findRow(note.id)?.scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
	}

	/** Whether a note is in view, or, for none, the start of the list. */
	private isInView(id: string | undefined) {
		if (id === undefined) return scrollY === 0;
		const box = this.findRow(id)?.getBoundingClientRect();
		return box !== undefined && box.bottom > 0 && box.top < find('.dock').getBoundingClientRect().top;
	}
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
