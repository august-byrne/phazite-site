// SPDX-License-Identifier: AGPL-3.0-or-later
// The switches for a mix's stems on a listening page (ListeningPage.astro), where it came with them: in a bubble that a
// button beside the player's opens. What is on is what is heard (player.ts). Solo has one alone, and, pressed again, what
// was on before.

import { bringIntoView, clone, find, setAttribute, setChildren, setText } from './page';
import type { Player } from './player';
import type { Stem } from './song';
import { canPlayStems } from './stems';

/** What a mix has that came without any, or with one, which is all of it. */
const none: readonly Stem[] = [];
/** How long what was switched may take to be heard, in milliseconds, before it is said that it loads. */
const loadsAfter = 400;

export class StemSwitch {
	/** Called as the bubble is to open, for what is in its place to go. */
	onOpen = () => {};
	/** Called with what opens or closes it, which moves what is over it. */
	onMove = (move: () => void) => move();

	private readonly opener = find('#stems-open');
	private readonly bubble = find('#stems');
	private readonly rows = find('ul', this.bubble);
	private readonly late = find('.late', this.bubble);
	private readonly trouble = find('#stems-trouble');
	/** Whether the listener has it open, and whether something else is in its place meanwhile. */
	private isOpen = false;
	private isCovered = false;
	private isPlayable = typeof AudioDecoder !== 'undefined';
	private untilLate: ReturnType<typeof setTimeout> | undefined;

	/** The stems there are, and which of them are on. */
	private stems = none;
	private on: readonly boolean[] = [];
	/** What was on before one was alone. */
	private before: readonly boolean[] | undefined;
	/** What was on as the stems failed, for when they are tried again. */
	private lost: readonly boolean[] | undefined;

	constructor(private readonly player: Player) {
		this.opener.addEventListener('click', () => (this.isShown ? this.close() : this.open()));
		// The space bar goes on playing and stopping the song after a press on one of these, too.
		for (const part of [this.opener, this.bubble]) part.addEventListener('mousedown', (event) => event.preventDefault());
		const have = (button: Element, getWhat: () => readonly boolean[]) =>
			button.addEventListener('click', () => {
				// The button goes.
				const next = this.isShown ? this.bubble : find('#play');
				if (document.activeElement === button) next.focus({ preventScroll: true });
				this.before = undefined;
				this.have(getWhat());
			});
		for (const button of document.querySelectorAll('.all-on')) have(button, () => this.on.map(() => true));
		have(find('button', this.trouble), () => this.lost ?? this.on);
	}

	/** Shows the switches for the mix that plays, all on, if it has others than they are for. */
	show() {
		const { tracks = none } = this.player.mix.stems ?? {};
		const stems = tracks.length > 1 ? tracks : none;
		if (stems === this.stems) return;
		this.stems = stems;
		this.before = undefined;
		if (stems.length === 0) this.close(find('#play'));
		this.opener.hidden = stems.length === 0;
		this.opener.classList.toggle('many', stems.length > 9);
		if (stems.length > 0)
			canPlayStems().then((isPlayable) => {
				this.isPlayable = isPlayable;
				this.showState();
			});
		const words = stems.flatMap(({ name }) => name.split(/\s/));
		this.rows.style.setProperty('--longest', String(Math.max(0, ...words.map((word) => word.length))));
		const rows = stems.map((stem, index) => this.make(stem, index));
		setChildren(this.rows, rows);
		this.take(stems.map(() => true));
	}

	/** Says whether what was switched is still to be heard, if that takes a while: with each frame while the song plays. */
	follow() {
		if (this.player.isJoining) {
			this.untilLate ??= setTimeout(() => setText(this.late, 'Loading'), loadsAfter);
			return;
		}
		clearTimeout(this.untilLate);
		this.untilLate = undefined;
		setText(this.late, '');
	}

	/** Has all on again, as the stems can't be heard, and offers to try again. */
	fail() {
		const { on } = this;
		this.before = undefined;
		this.take(on.map(() => true));
		this.lost = on;
		this.trouble.hidden = false;
	}

	/** The name of the one that is on alone, if one is. */
	get alone() {
		return this.stems.find((_, index) => this.isAlone(index))?.name;
	}

	get isShown() {
		return !this.bubble.hidden;
	}

	/** Has the bubble wait while something else is in its place. */
	cover(isCovered: boolean) {
		this.isCovered = isCovered;
		this.showBubble();
	}

	/** Closes it. If the keyboard was there, it goes back to the button, or elsewhere where that goes, too. */
	close(next = this.opener) {
		const hadFocus = [this.opener, this.bubble].some((part) => part.contains(document.activeElement));
		this.isOpen = false;
		this.onMove(() => this.showBubble());
		if (hadFocus) next.focus({ preventScroll: true });
	}

	private open() {
		if (this.isPlayable) this.player.openStems();
		this.isOpen = true;
		this.onOpen();
		this.onMove(() => this.showBubble());
		bringIntoView(this.bubble);
		// With the keyboard, the first of them is next.
		if (document.activeElement === this.opener) this.bubble.focus({ preventScroll: true });
	}

	private showBubble() {
		const isShown = this.isOpen && !this.isCovered;
		this.bubble.hidden = !isShown;
		setAttribute(this.opener, 'aria-expanded', String(isShown));
	}

	private isAlone(index: number) {
		return this.on.every((isOn, other) => isOn === (other === index));
	}

	private make({ name, colour }: Stem, index: number) {
		const row = clone('#stem');
		const toggle = find('.toggle', row);
		const solo = find('.solo', row);
		row.style.setProperty('--colour', `var(--section-${colour})`);
		setText(find('.name', row), name);
		setAttribute(solo, 'aria-label', `Solo ${name}`);
		toggle.addEventListener('click', () => {
			this.before = undefined;
			this.have(this.on.map((isOn, other) => (other === index ? !isOn : isOn)));
		});
		solo.addEventListener('click', () => {
			if (this.isAlone(index)) return this.have(this.takeBefore());
			this.before ??= this.on;
			this.have(this.on.map((_, other) => other === index));
		});
		return row;
	}

	private takeBefore() {
		const { before = this.on.map(() => true) } = this;
		this.before = undefined;
		return before;
	}

	/** Has these on, as the listener says with a press. */
	private have(on: readonly boolean[]) {
		this.player.openStems();
		this.player.setStems(on);
		this.take(on);
	}

	private take(on: readonly boolean[]) {
		this.on = on;
		this.lost = undefined;
		this.trouble.hidden = true;
		this.showState();
	}

	private showState() {
		const { on, rows } = this;
		const count = on.filter(Boolean).length;
		const isWhole = count === on.length;
		for (const [index, row] of [...rows.children].entries()) {
			setAttribute(find('.toggle', row), 'aria-pressed', String(on[index]));
			setAttribute(find('.solo', row), 'aria-pressed', String(this.isAlone(index)));
		}
		rows.hidden = !this.isPlayable;
		find('.too-old', this.bubble).hidden = this.isPlayable;
		for (const button of document.querySelectorAll<HTMLElement>('.all-on')) button.hidden = isWhole;
		setText(find('.count', this.opener), isWhole ? '' : `${count}/${on.length}`);
		setText(find('.unseen', this.opener), isWhole ? '' : `${count} of ${on.length} on`);
		// Among the notes there is no bubble, but a song that isn't whole.
		const many = count === 0 ? 'No stem is on.' : `${count} of ${on.length} stems are on.`;
		find('#some-off').hidden = isWhole;
		setText(find('#some-off span'), this.alone === undefined ? many : `Only ${this.alone} is on.`);
	}
}
