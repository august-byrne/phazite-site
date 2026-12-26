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
	/** Called when the listener starts or stops the song. */
	onPress = () => {};

	private readonly bars = [...document.querySelectorAll<HTMLElement>('.bar')];
	/** Where to go, in seconds, once the browser can. */
	private next: number | undefined;
	private frame = 0;
	/** The whole file on its way, and whether it is what plays: takeWhole(). */
	private taking: Promise<void> | undefined;
	private isWhole = false;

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
			if (event.key !== ' ' || event.repeat || isTaken) return;
			event.preventDefault();
			this.press();
		});

		for (const event of ['play', 'pause', 'timeupdate', 'seeking'] as const)
			sound.addEventListener(event, () => this.show());
		sound.addEventListener('waiting', () => button.classList.add('waiting'));
		for (const event of ['playing', 'pause'] as const)
			sound.addEventListener(event, () => button.classList.remove('waiting'));

		sound.addEventListener('loadedmetadata', () => this.arrive());
		sound.addEventListener('error', () => this.recover());
		find('#retry').addEventListener('click', () => {
			this.play();
			button.focus();
		});
		// The sound may have failed before this ran.
		if (sound.error) this.recover();

		if ('mediaSession' in navigator)
			navigator.mediaSession.metadata = new MediaMetadata({ title: song.title, artist: song.version.name });
		this.show();
	}

	get isPlaying() {
		return !sound.paused;
	}

	play() {
		// After trouble, from the start: its file again.
		if (!trouble.hidden) {
			trouble.hidden = true;
			this.next = this.getSeconds();
			this.isWhole = false;
			sound.src = source;
		}
		// A browser that refuses leaves the button at Play; what goes wrong with the sound, its error event tells.
		sound.play().catch(() => this.show());
	}

	pause() {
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
		if (this.next === undefined || this.taking || sound.readyState === 0) return;
		sound.currentTime = this.next;
		// A browser that can't go there stays where it is.
		if (this.isWhole || Math.abs(sound.currentTime - this.next) < 0.5) this.next = undefined;
		else this.takeWhole().catch(() => (this.next = undefined));
	}

	private press() {
		this.onPress();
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

	private recover() {
		const say = () => {
			this.pause();
			trouble.hidden = false;
		};
		if (this.isWhole) say();
		else this.takeWhole().catch(say);
	}

	/**
	 * Takes the sound's whole file first and plays that copy: some servers can't send a part of a file, and from those
	 * Safari plays nothing and the other browsers can't go to a bar.
	 */
	private takeWhole() {
		const take = async () => {
			const response = await fetch(source);
			if (!response.ok) throw new Error(`The song's file answered ${response.status}.`);
			const file = await response.blob();
			const wasPlaying = this.isPlaying;
			this.next ??= sound.currentTime;
			this.isWhole = true;
			sound.src = URL.createObjectURL(file);
			if (wasPlaying) this.play();
		};
		return (this.taking ??= take().finally(() => (this.taking = undefined)));
	}
}

function setText(element: Element, text: string) {
	if (element.textContent !== text) element.textContent = text;
}

function setLabel(element: Element, label: string) {
	if (element.ariaLabel !== label) element.ariaLabel = label;
}
