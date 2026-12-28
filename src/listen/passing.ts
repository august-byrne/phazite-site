// SPDX-License-Identifier: AGPL-3.0-or-later
// The notes a listening page's song has just played past (ListeningPage.astro). Each shows over the pointer for as long
// as it takes to read, the last one nearest to it, and a press opens it.

import { describeWriter, type Note, type NoteKeeper } from './notes';
import { clone, find, reducedMotion } from './page';
import type { Player } from './player';
import type { Song } from './song';

/** How long a note takes to go, in seconds, as listen.css has it. */
const goingTime = 0.25;

/** A note that shows, and until where in the song it does, in seconds. */
interface Passing {
	note: Note;
	until: number;
	element: HTMLElement;
}

export class PassingNotes {
	/** Called when one is pressed. */
	onPick = (_note: Note) => {};

	private readonly box = find('#passing');
	private shown: readonly Passing[] = [];
	/** The one that the last press came down on, if any. */
	private pressed: Passing | undefined;

	constructor(
		private readonly song: Song,
		private readonly notes: NoteKeeper,
		private readonly player: Player
	) {
		document.addEventListener('pointerdown', (event) => {
			this.pressed = this.findPressed(event);
			// It doesn't go from under a finger that is just pressing it.
			if (this.pressed) this.pressed.until += 1;
		});
		// The next one may have its place by the time the press ends. A screen reader's comes down on nothing.
		this.box.addEventListener('click', (event) => this.pick(event.detail > 0 ? this.pressed : this.findPressed(event)));
		addEventListener('resize', () => this.measure());
	}

	/** Shows notes that the song has just come to, in its order. One that shows already stays as it is. */
	add(notes: readonly Note[]) {
		const come = notes.filter(({ id }) => !this.shown.some(({ note }) => note.id === id));
		this.show([...this.shown, ...come.map((note) => this.make(note))]);
	}

	/** Has each go that was there for long enough or that the song has left, and one that another tab changed. */
	follow() {
		const { isPlaying, seconds } = this.player;
		this.show(
			this.shown.filter(({ note, until }) => {
				const now = this.notes.find(note.id);
				return note.at <= seconds && seconds < until && now?.at === note.at && now.text === note.text;
			})
		);
		for (const { until, element } of this.shown) element.classList.toggle('going', isPlaying && seconds > until - goingTime);
	}

	clear() {
		this.show([]);
	}

	/** Makes a change on the page, and has those that show slide from where they were to where they are then. */
	slide(change: () => void) {
		const places = this.shown.map(({ element }) => [element, element.getBoundingClientRect().top] as const);
		change();
		this.measure();
		if (reducedMotion.matches) return;
		for (const [element, top] of places) {
			const by = top - element.getBoundingClientRect().top;
			if (!element.isConnected || by === 0) continue;
			// It may be on its way already.
			const timing = { duration: 200, easing: 'ease-out', composite: 'add' } as const;
			element.animate({ transform: [`translateY(${by}px)`, 'none'] }, timing);
		}
	}

	private make(note: Note): Passing {
		const element = clone('#passing-note');
		const writer = describeWriter(note, this.song);
		find('.name', element).textContent = writer && `${writer}: `;
		find('.text', element).textContent = note.text;
		return { note, until: note.at + getReadingTime(note.text), element };
	}

	private findPressed({ target }: Event) {
		return this.shown.find(({ element }) => element.contains(target as Node));
	}

	private pick(pressed: Passing | undefined) {
		if (!pressed || !this.shown.includes(pressed)) return;
		this.onPick(pressed.note);
		this.show(this.shown.filter((it) => it !== pressed));
	}

	/** Tells listen.css where in the window they end, for how much room there is over that. */
	private measure() {
		this.box.style.setProperty('--foot', `${this.box.getBoundingClientRect().bottom}px`);
	}

	private show(next: readonly Passing[]) {
		const gone = this.shown.filter((it) => !next.includes(it));
		const come = next.filter((it) => !this.shown.includes(it));
		if (gone.length + come.length === 0) return;
		this.slide(() => {
			for (const { element } of gone) element.remove();
			for (const { element } of come) this.box.prepend(element);
		});
		this.shown = next;
	}
}

/** How long it takes to see a note and read it, in seconds, or, for a long one, as much of it as shows. */
function getReadingTime(text: string) {
	return Math.min(Math.max(2 + text.length / 15, 4), 10);
}
