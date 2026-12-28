// SPDX-License-Identifier: AGPL-3.0-or-later
// The listening page's player: plays the song, goes to a moment of it, and holds it at one while a hand moves it. What
// shows where the song is (timeline.ts) follows it.

import { find, setAttribute } from './page';
import { clampTime, type Song } from './song';

const sound = find<HTMLAudioElement>('#sound');
const source = sound.src;
const button = find<HTMLButtonElement>('#play');
const trouble = find('#trouble');
/** Whether the browser plays no sound of this kind, Opus in an MP4 file. Safari knows it by the first of these names only. */
const isTooOld =
	source.endsWith('.m4a') && ['Opus', 'opus'].every((name) => !sound.canPlayType(`audio/mp4; codecs="${name}"`));

/** How far from where it was sent a browser may be, in seconds: some go to the start of a frame of the MP3, which is 26 ms. */
const reach = 0.05;
/** How far a browser may set its time back once it knows how late the sound is heard, in seconds. */
const setBack = 0.5;

export class Player {
	/** Called when the song may be elsewhere: with each frame while it plays. */
	onMove = () => {};
	/** Called when the song starts, with a press here or, say, on a headset. */
	onPlay = () => {};
	/** Called with each stretch of the song that has played, up to where it is now, in seconds: not with one it was sent past. */
	onPlayed = (_from: number, _to: number) => {};

	/** Where a hand holds the song, in seconds: holdAt(). */
	private held: number | undefined;
	/** Where to go, in seconds, once the browser can. */
	private next: number | undefined;
	/** Where the song started, was sent or ran out of sound, until it plays on from there. */
	private from: number | undefined;
	/** Since when it has stood still there with its sound at hand: freeStuck(). */
	private waitsSince = 0;
	/** How far it has played on from where it was last sent, in seconds: tellPlayed(). */
	private playedTo = 0;
	private frame = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	/** Whether the whole file is on its way, and whether it is what plays: takeWhole(). */
	private isTaking = false;
	private isWhole = false;
	/** How many times more that file is taken if the sound fails. */
	private takesLeft = 2;
	/** Whether the song plays once it is where it should go in that file. */
	private goesOn = false;

	constructor(private readonly song: Song) {
		button.addEventListener('click', () => this.press());
		// Space plays and stops, but where it already presses or types something.
		document.addEventListener('keydown', (event) => {
			const isTaken = (event.target as Element).closest?.('button, a, textarea, input:not(#place)');
			if (event.key !== ' ' || isTaken) return;
			event.preventDefault();
			if (!event.repeat) this.press();
		});

		for (const event of ['play', 'seeking', 'waiting'] as const) sound.addEventListener(event, () => this.wait());
		// The browser's own controls may send it elsewhere, too.
		sound.addEventListener('seeking', () => (this.playedTo = this.seconds));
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

	get isHeld() {
		return this.held !== undefined;
	}

	/** How many seconds of the song go by in one: 1 while it plays, but 0 while it waits for its sound. */
	get speed() {
		return sound.paused || this.isHeld || this.next !== undefined || this.from !== undefined ? 0 : sound.playbackRate;
	}

	/** Where the song is, in seconds: right where it was sent, until the browser is past its reach from there. */
	get seconds() {
		if (this.held !== undefined) return this.held;
		if (this.next !== undefined) return this.next;
		const at = sound.currentTime;
		if (this.from !== undefined && Math.abs(at - this.from) <= reach) return this.from;
		// A song that plays doesn't go back, though the browser's time may: it waits until that has caught up.
		const back = this.playedTo - at;
		return back > 0 && back < setBack && !sound.paused && !sound.seeking ? this.playedTo : at;
	}

	play() {
		this.letGo();
		this.onPlay();
		// After trouble, from the start: its file again.
		if (!trouble.hidden) {
			trouble.hidden = true;
			this.next = this.seconds;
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
		this.letGo();
		sound.pause();
		this.show();
	}

	/** Holds the song at a moment, silent, as a hand on it does. It goes on, if it played, once that lets go. */
	holdAt(seconds: number) {
		if (!sound.paused) {
			this.goesOn = true;
			sound.pause();
		}
		this.held = clampTime(this.song, seconds);
		this.playedTo = this.held;
		this.show();
	}

	letGo() {
		if (this.held !== undefined) this.goTo(this.held);
	}

	/** Goes to a moment, in seconds, and plays on from there if the song plays. */
	goTo(seconds: number) {
		this.held = undefined;
		this.next = clampTime(this.song, seconds);
		this.playedTo = this.next;
		this.arrive();
		this.show();
	}

	/** Goes where the song should, once the browser can, and on from there. */
	private arrive(triesLeft = 100) {
		clearTimeout(this.timer);
		if (this.next === undefined || this.isHeld || this.isTaking || sound.readyState === 0 || !trouble.hidden) return;
		// WebKitGTK may not know yet how long the song is, and tells no one once it does. Sent past the end it knows, the
		// song would be over.
		const isKnown = sound.duration >= this.next;
		if (isKnown) sound.currentTime = this.next;
		// Another browser that can't go there stays where it is.
		if (!isKnown || Math.abs(sound.currentTime - this.next) > reach) {
			if (!this.isWhole) this.takeWhole();
			else if (triesLeft > 0) this.timer = setTimeout(() => this.arrive(triesLeft - 1), 50);
			else this.fail();
			return;
		}
		this.wait();
		this.next = undefined;
		if (this.goesOn) this.start();
		this.goesOn = false;
	}

	/** Lets the sound play. A browser that refuses leaves the button at Play; what goes wrong, its error event tells. */
	private start() {
		this.wait();
		sound.play().catch(() => this.show());
	}

	private wait() {
		this.from = this.seconds;
		this.waitsSince = performance.now();
	}

	/**
	 * Stops and starts a song that has stood still for a second though it says that it plays and has its sound: WebKitGTK
	 * may leave it so after a jump.
	 */
	private freeStuck() {
		const { from, song } = this;
		if (from === undefined || sound.paused) return;
		// On a slow connection Chromium waits until it has some four seconds.
		const enough = Math.min(from + 5, song.seconds - 0.5);
		const { buffered } = sound;
		const parts = Array.from({ length: buffered.length }, (_, i) => [buffered.start(i), buffered.end(i)] as const);
		if (!parts.some(([start, end]) => start <= from && end >= enough)) this.waitsSince = performance.now();
		if (performance.now() - this.waitsSince < 1000) return;
		sound.pause();
		this.start();
	}

	/** Whether the song waits: for a hand to let go, for the whole file, or in it for the place where it should go. */
	private get isOnHold() {
		return this.isHeld || this.isTaking || (this.isWhole && this.next !== undefined);
	}

	private press() {
		if (this.isPlaying) this.pause();
		else this.play();
	}

	/** Shows where the song is: once, and with each frame while it plays. */
	private show() {
		cancelAnimationFrame(this.frame);
		if (this.isPlaying && !this.isHeld) this.frame = requestAnimationFrame(() => this.show());

		button.classList.toggle('playing', this.isPlaying);
		// By its time: after a jump WebKit doesn't say that it plays on.
		if (this.from !== undefined && Math.abs(sound.currentTime - this.from) > reach) this.from = undefined;
		this.tellPlayed();
		this.freeStuck();
		button.classList.toggle('waiting', this.isPlaying && !this.isHeld && this.speed === 0);
		setAttribute(button, 'aria-label', this.isPlaying ? 'Pause' : 'Play');

		this.onMove();
	}

	private tellPlayed() {
		const { from, playedTo, seconds } = this;
		// It is where the browser's own controls sent it before their event says so.
		if (from !== undefined || sound.seeking) return;
		this.playedTo = seconds;
		// Once it stops it may turn out to be a little before where it seemed to be.
		if (seconds > playedTo) this.onPlayed(playedTo, seconds);
	}

	/** Tries again, with the whole file, if the sound failed: twice, as WebKitGTK may refuse that file at first. */
	private recover() {
		if (!sound.error) return;
		// Chromium has stopped a song that played by now.
		this.goesOn ||= button.classList.contains('playing');
		if (this.takesLeft > 0 && !isTooOld) this.takeWhole();
		else this.fail();
	}

	private fail() {
		this.pause();
		if (isTooOld) trouble.textContent = 'Update your browser to hear the song.';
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
