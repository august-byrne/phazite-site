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
	/** Where the browser said that it waits for more of the sound, until it plays on from there. */
	private stuckAt: number | undefined;
	private frame = 0;
	/** Whether the whole file is on its way, and whether it is what plays: takeWhole(). */
	private isTaking = false;
	private isWhole = false;
	/** Whether the song plays once that file is here. */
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

		for (const event of ['play', 'pause', 'timeupdate', 'seeking'] as const)
			sound.addEventListener(event, () => this.show());
		sound.addEventListener('waiting', () => (this.stuckAt = sound.currentTime));
		sound.addEventListener('play', () => this.onPlay());
		sound.addEventListener('loadedmetadata', () => {
			const { goesOn } = this;
			this.goesOn = false;
			// First where it goes, then on from there: WebKit may end a song that is sent on as it starts.
			this.arrive();
			if (goesOn) this.play();
		});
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
			sound.src = source;
		}
		if (this.isComing) this.goesOn = true;
		// A browser that refuses leaves the button at Play; what goes wrong with the sound, its error event tells.
		else sound.play().catch(() => this.show());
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

	private arrive() {
		if (this.next === undefined || this.isTaking || sound.readyState === 0 || !trouble.hidden) return;
		sound.currentTime = this.next;
		// A browser that can't go there stays where it is.
		if (this.isWhole || Math.abs(sound.currentTime - this.next) < 0.5) this.next = undefined;
		else this.takeWhole();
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
		if (sound.currentTime !== this.stuckAt) this.stuckAt = undefined;
		const isWaiting = this.next !== undefined || this.stuckAt !== undefined;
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

	/** Tries once more, with the whole file, if the sound failed. */
	private recover() {
		if (!sound.error) return;
		if (this.isWhole) this.fail();
		else this.takeWhole();
	}

	private fail() {
		this.pause();
		trouble.hidden = false;
	}

	/** Whether the whole file is still on its way, or only just here. */
	private get isComing() {
		return this.isTaking || (this.isWhole && sound.readyState === 0);
	}

	/**
	 * Takes the sound's whole file first and plays that copy, the song waiting meanwhile: some servers can't send a part of
	 * a file, and from those Safari plays nothing and the other browsers can't go to a bar.
	 */
	private async takeWhole() {
		if (this.isTaking) return;
		this.isTaking = true;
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
