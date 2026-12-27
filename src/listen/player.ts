// SPDX-License-Identifier: AGPL-3.0-or-later
// The listening page's player: plays the song, shows where it is, over the rows of bars and beside the play button, and
// goes to the bar that is tapped or that the arrow keys pick.

import { countBars, describeBar, formatTime, getBarAt, getSectionAt, type Song } from './song';

/** An element the page has. */
export function find<T extends Element = HTMLElement>(selector: string, within: ParentNode = document) {
	const element = within.querySelector<T>(selector);
	if (!element) throw new Error(`The page has no ${selector}.`);
	return element;
}

const sound = find<HTMLAudioElement>('#sound');
const source = sound.src;
const button = find<HTMLButtonElement>('#play');
const slider = find<HTMLInputElement>('#place');
const playhead = find('#playhead');
const trouble = find('#trouble');

export class Player {
	/** The bar that plays, or would, from 1. */
	bar = 0;
	/** Called when that is another one. */
	onBar = () => {};
	/** Called when the song starts, with a press here or, say, on a headset. */
	onPlay = () => {};

	private readonly bars = [...document.querySelectorAll<HTMLElement>('.bar')];
	/** Where to go, in seconds, once the browser can. */
	private next: number | undefined;
	/** Where the song started, was sent or ran out of sound, until it plays on from there. */
	private from: number | undefined;
	private frame = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	/** Whether the whole file is on its way, and whether it is what plays: takeWhole(). */
	private isTaking = false;
	private isWhole = false;
	/** How many times more that file is taken if the sound fails. */
	private takesLeft = 2;
	/** Whether the song plays once it is where it should go in that file. */
	private goesOn = false;

	constructor(private readonly song: Pick<Song, 'title' | 'version' | 'bars' | 'sections'>) {
		button.addEventListener('click', () => this.press());
		slider.addEventListener('input', () => this.goTo(Number(slider.value)));
		find('.bars').addEventListener('click', (event) => {
			const bar = (event.target as Element).closest<HTMLElement>('.bar');
			if (bar) this.goTo(Number(bar.dataset.bar));
		});
		// Space plays and stops, but where it already presses or types something.
		document.addEventListener('keydown', (event) => {
			const isTaken = (event.target as Element).closest?.('button, a, textarea, input:not(#place)');
			if (event.key !== ' ' || isTaken) return;
			event.preventDefault();
			if (!event.repeat) this.press();
		});

		for (const event of ['play', 'seeking', 'waiting'] as const)
			sound.addEventListener(event, () => (this.from = sound.currentTime));
		for (const event of ['play', 'pause', 'timeupdate', 'seeking'] as const)
			sound.addEventListener(event, () => this.show());
		sound.addEventListener('play', () => {
			this.onPlay();
			// Started on a headset, say, it waits all the same.
			if (this.isOnHold) {
				sound.pause();
				this.goesOn = true;
			}
		});
		sound.addEventListener('loadedmetadata', () => this.arrive());
		sound.addEventListener('error', () => this.recover());
		find('#retry').addEventListener('click', () => {
			this.play();
			button.focus();
		});
		// It may have failed before this ran.
		this.recover();

		if ('mediaSession' in navigator)
			navigator.mediaSession.metadata = new MediaMetadata({ title: song.title, artist: song.version.name });
		this.show();
	}

	get isPlaying() {
		return !sound.paused || this.goesOn;
	}

	play() {
		this.onPlay();
		// After trouble, from the start: its file again.
		if (!trouble.hidden) {
			trouble.hidden = true;
			this.next = this.getSeconds();
			this.isWhole = false;
			this.takesLeft = 2;
			sound.src = source;
		}
		if (this.isOnHold) {
			this.goesOn = true;
			// WebKit lets a song start later, without a press, only where a press has loaded or played one.
			sound.load();
		} else this.start();
		this.show();
	}

	pause() {
		this.goesOn = false;
		sound.pause();
		this.show();
	}

	/** Goes to a bar's start, and plays on from there if the song plays. */
	goTo(bar: number) {
		this.next = this.song.bars[Math.min(Math.max(bar, 1), countBars(this.song)) - 1] ?? 0;
		this.arrive();
		this.show();
	}

	/** Goes where the song should, once the browser can, and on from there. */
	private arrive(triesLeft = 100) {
		clearTimeout(this.timer);
		if (this.next === undefined || this.isTaking || sound.readyState === 0 || !trouble.hidden) return;
		// WebKitGTK may not know yet how long the song is, and tells no one once it does. Sent past the end it knows, the
		// song would be over.
		const isKnown = sound.duration >= this.next;
		if (isKnown) sound.currentTime = this.next;
		// Another browser that can't go there stays where it is.
		if (!isKnown || Math.abs(sound.currentTime - this.next) > 0.5) {
			if (!this.isWhole) this.takeWhole();
			else if (triesLeft > 0) this.timer = setTimeout(() => this.arrive(triesLeft - 1), 50);
			else this.fail();
			return;
		}
		this.next = undefined;
		if (this.goesOn) this.start();
		this.goesOn = false;
	}

	/** Lets the sound play. A browser that refuses leaves the button at Play; what goes wrong, its error event tells. */
	private start() {
		sound.play().catch(() => this.show());
	}

	/** Whether the song waits for the whole file, or in it for the place where it should go. */
	private get isOnHold() {
		return this.isTaking || (this.isWhole && this.next !== undefined);
	}

	private press() {
		if (this.isPlaying) this.pause();
		else this.play();
	}

	private getSeconds() {
		return this.next ?? sound.currentTime;
	}

	/** Shows where the song is: once, and with each frame while it plays. */
	private show() {
		cancelAnimationFrame(this.frame);
		if (this.isPlaying) this.frame = requestAnimationFrame(() => this.show());

		button.classList.toggle('playing', this.isPlaying);
		// By its time: after a jump WebKit doesn't say that it plays on.
		if (this.from !== undefined && Math.abs(sound.currentTime - this.from) > 0.05) this.from = undefined;
		const isWaiting = this.next !== undefined || this.from !== undefined;
		button.classList.toggle('waiting', this.isPlaying && isWaiting);
		setLabel(button, this.isPlaying ? 'Pause' : 'Play');

		const seconds = this.getSeconds();
		const bar = getBarAt(this.song, seconds);
		if (bar !== this.bar) this.showBar(bar);

		const start = this.song.bars[bar - 1] ?? 0;
		const end = this.song.bars[bar] ?? start;
		const part = Math.min(Math.max((seconds - start) / (end - start), 0), 1);
		playhead.style.setProperty('--part', part.toFixed(4));
		setText(find('#time'), formatTime(seconds));
	}

	private showBar(bar: number) {
		this.bar = bar;
		this.bars.forEach((element, index) => element.classList.toggle('played', index + 1 < bar));

		const element = this.bars[bar - 1];
		if (element) {
			find('path', playhead).setAttribute('d', find('path', element).getAttribute('d') ?? '');
			element.append(playhead);
		}

		setText(find('#bar'), `Bar ${bar}`);
		setText(find('#section'), getSectionAt(this.song, bar)?.name ?? '');
		slider.value = String(bar);
		slider.setAttribute('aria-valuetext', describeBar(this.song, bar));
		this.onBar();
	}

	/** Tries again, with the whole file, if the sound failed: twice, as WebKitGTK may refuse that file at first. */
	private recover() {
		if (!sound.error) return;
		if (this.takesLeft > 0) this.takeWhole();
		else this.fail();
	}

	private fail() {
		this.pause();
		trouble.hidden = false;
	}

	/**
	 * Takes the sound's whole file first and plays that copy, the song waiting meanwhile: some servers can't send a part of
	 * a file, and from those Safari plays nothing and the other browsers can't go to a bar.
	 */
	private async takeWhole() {
		if (this.isTaking) return;
		this.isTaking = true;
		this.takesLeft--;
		this.next ??= sound.currentTime;
		this.goesOn = this.isPlaying;
		sound.pause();
		try {
			const response = await fetch(source);
			if (!response.ok) throw new Error(`The song's file answered ${response.status}.`);
			sound.src = URL.createObjectURL(await response.blob());
			this.isWhole = true;
		} catch {
			this.fail();
		}
		this.isTaking = false;
	}
}

function setText(element: Element, text: string) {
	if (element.textContent !== text) element.textContent = text;
}

function setLabel(element: Element, label: string) {
	if (element.ariaLabel !== label) element.ariaLabel = label;
}
