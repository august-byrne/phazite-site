// SPDX-License-Identifier: AGPL-3.0-or-later
// The listening page's player: plays the song, goes to a moment of it, and holds it at one while a hand moves it. What
// shows where the song is (timeline.ts) follows it. The page's audio element plays the whole mix. While some of its stems
// are off, those play in its place, from right where it was (stems.ts).

import { find, setAttribute } from './page';
import { clampTime, type Mix } from './song';
import { StemPlayer } from './stems';

const sound = find<HTMLAudioElement>('#sound');
const button = find<HTMLButtonElement>('#play');
const trouble = find('#trouble');
/** Whether the browser plays no Opus in an MP4 file, as links have it. Safari knows that by the first of these names only. */
const isTooOld =
	sound.src.endsWith('.m4a') && ['Opus', 'opus'].every((name) => !sound.canPlayType(`audio/mp4; codecs="${name}"`));

/** How far from where it was sent a browser may be, in seconds: some go to the start of a frame of the MP3, which is 26 ms. */
const reach = 0.05;
/** How far a browser may set its time back once it knows how late the sound is heard, in seconds. */
const setBack = 0.5;
/** How long a song may stand still with its sound at hand, in milliseconds, before it is stopped and started: freeStuck(). */
const patience = 1000;

export class Player {
	/** Called when the song may be elsewhere: with each frame while it plays. */
	onMove = () => {};
	/** Called when the song starts, with a press here or, say, on a headset. */
	onPlay = () => {};
	/** Called with each stretch of the song that has played, up to where it is now, in seconds: not with one it was sent past. */
	onPlayed = (_from: number, _to: number) => {};
	/** Called when its sound can't be played. */
	onFail = () => {};
	/** Called when its stems can't be: the whole mix goes on by then. */
	onStemsFail = () => {};

	/** What plays the song, and its stems, once they are open: openStems(). */
	private source: HTMLAudioElement | StemPlayer = sound;
	private stems: StemPlayer | undefined;
	/** Where a hand holds the song, in seconds: holdAt(). */
	private held: number | undefined;
	/** Where to go, in seconds, once the browser can. */
	private next: number | undefined;
	/** Where the song started, was sent or ran out of sound, until it plays on from there. */
	private from: number | undefined;
	/** Since when it has stood still there with its sound at hand, and how long it may, in milliseconds: freeStuck(). */
	private waitsSince = 0;
	private maxWait = patience;
	/** How far it has played on from where it was last sent, in seconds: tellPlayed(). */
	private playedTo = 0;
	private frame = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	/** What ends the whole file's way here, while it is on that, and whether it is what plays: takeWhole(). */
	private taking: AbortController | undefined;
	private isWhole = false;
	/** How many times more that file is taken if the sound fails. */
	private takesLeft = 2;
	/** Whether the song, which waits, plays once it needn't any more: goOn(). */
	private goesOn = false;

	constructor(
		private title: string,
		/** The mix that plays: the one whose sound the page has from the start, until take(). */
		public mix: Mix
	) {
		button.addEventListener('click', () => this.press());
		// Space plays and stops, but where it already presses or types something.
		document.addEventListener('keydown', (event) => {
			const isTaken = (event.target as Element).closest?.('button, a, textarea, input:not(#place, [name="mix"])');
			if (event.key !== ' ' || isTaken) return;
			event.preventDefault();
			if (!event.repeat) this.press();
		});

		this.follow(sound);
		sound.addEventListener('play', () => {
			// A headset's key, say, knows nothing of the stems that play in its place.
			if (this.source === sound || sound.paused) return;
			sound.pause();
			this.press();
		});
		sound.addEventListener('loadedmetadata', () => this.arrive());
		sound.addEventListener('seeked', () => this.goOn());
		sound.addEventListener('error', () => this.recover());
		find('#retry').addEventListener('click', () => {
			this.play();
			button.focus();
		});
		// It may have failed before this ran.
		this.recover();

		this.setTitle(title);
		this.show();
	}

	/** Tells the browser what plays, which shows it outside the page: on a phone that is locked, say. */
	setTitle(title: string) {
		this.title = title;
		if (!('mediaSession' in navigator)) return;
		navigator.mediaSession.metadata = new MediaMetadata({ title, artist: this.mix.version.name });
	}

	/** Goes along with what plays the song, for as long as it does. */
	private follow(source: EventTarget) {
		const on = (events: readonly string[], act: () => void) => {
			for (const event of events) source.addEventListener(event, () => this.source === source && act());
		};
		on(['play', 'seeking', 'waiting'], () => this.wait());
		// The browser's own controls may send it elsewhere, too.
		on(['seeking'], () => (this.playedTo = this.seconds));
		on(['pause'], () => this.source.paused && this.choose());
		on(['play', 'pause', 'timeupdate', 'seeking'], () => this.show());
		on(['play'], () => {
			this.onPlay();
			// Started on a headset, say, it waits all the same.
			if (this.isOnHold) this.rest();
			// And a stem may have been switched after its end: choose().
			else if (this.chosen !== this.source && !this.isJoining) this.choose();
		});
	}

	/** Has another mix in the place of this one, at a moment of it, in seconds, and plays on from there if the song plays. */
	take(mix: Mix, seconds: number) {
		this.rest();
		this.stems?.close();
		this.stems = undefined;
		this.source = sound;
		this.mix = mix;
		this.held = undefined;
		this.playedTo = clampTime(mix, seconds);
		this.load(this.playedTo);
		this.setTitle(this.title);
		cancelAnimationFrame(this.frame);
		this.frame = requestAnimationFrame(() => this.show());
	}

	/** Has the mix's stems at hand from now on, all on: setStems(). To be called in a press. */
	openStems() {
		const { mix } = this;
		if (this.stems || !mix.stems) return;
		const { sound: address, tracks } = mix.stems;
		const stems = new StemPlayer(address, tracks.length, mix.seconds, this.seconds, this.isPlaying);
		this.stems = stems;
		this.follow(stems);
		stems.addEventListener('error', () => {
			if (this.stems !== stems) return;
			this.closeStems();
			this.onStemsFail();
		});
		// For when the whole mix goes on after them by itself: in WebKit it can't unless a press has loaded or played it.
		if (sound.paused && sound.played.length === 0 && !sound.error) {
			this.next ??= sound.currentTime;
			sound.load();
		}
	}

	/** Lets go of them. The whole mix goes on. */
	closeStems() {
		const { stems } = this;
		this.stems = undefined;
		this.choose();
		stems?.close();
	}

	/** Says which of them are heard, in their order. The song plays on meanwhile. */
	setStems(on: readonly boolean[]) {
		const { stems } = this;
		if (!stems) return;
		stems.setOn(on);
		if (this.chosen === this.source) stems.leave();
		// Nothing of it is heard just now.
		else if (this.speed === 0) this.choose();
		else if (this.chosen === stems)
			stems.join(sound, () => {
				this.source = stems;
				sound.pause();
				this.show();
			});
		// Or they play, all of them on, which is as good as the whole mix until the song stops or goes elsewhere.
	}

	/** Whether what was switched isn't heard yet, as the stems still load. */
	get isJoining() {
		return this.stems?.isJoining ?? false;
	}

	/** What is to play the song, though something else may still. */
	private get chosen() {
		return this.stems && !this.stems.isWhole ? this.stems : sound;
	}

	/** Has what is to play the song do so, from where it is, while nothing of it is heard. */
	private choose() {
		this.stems?.leave();
		// What a hand holds has that once it lets go, and what has ended as it plays again.
		if (this.chosen !== this.source && !this.isHeld && !this.hasEnded) this.goTo(this.seconds);
	}

	get isPlaying() {
		return !this.source.paused || this.goesOn;
	}

	get isHeld() {
		return this.held !== undefined;
	}

	/** Whether it has played to its end, from where it would start anew. */
	get hasEnded() {
		return this.source.ended && !this.isHeld && this.next === undefined;
	}

	/** How many seconds of the song go by in one: 1 while it plays, but 0 while it waits for its sound. */
	get speed() {
		const { source } = this;
		return source.paused || this.isHeld || this.next !== undefined || this.from !== undefined ? 0 : source.playbackRate;
	}

	/** Where the song is, in seconds: right where it was sent, until the browser is past its reach from there. */
	get seconds() {
		if (this.held !== undefined) return this.held;
		if (this.next !== undefined) return this.next;
		const { source } = this;
		const at = source.currentTime;
		if (this.from !== undefined && Math.abs(at - this.from) <= reach) return this.from;
		// A song that plays doesn't go back, though the browser's time may: it waits until that has caught up.
		const back = this.playedTo - at;
		return back > 0 && back < setBack && !source.paused && !source.seeking ? this.playedTo : at;
	}

	play() {
		this.letGo();
		this.onPlay();
		// From its end to its start, as the page's own sound goes by itself.
		if (this.hasEnded && (this.source !== sound || this.chosen !== sound)) this.goTo(0);
		// After trouble, from the start: its file again.
		if (!trouble.hidden) this.load(this.seconds);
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
		this.source.pause();
		this.choose();
		this.show();
	}

	/** Holds the song at a moment, silent, as a hand on it does. It goes on, if it played, once that lets go. */
	holdAt(seconds: number) {
		this.rest();
		this.held = clampTime(this.mix, seconds);
		this.playedTo = this.held;
		this.show();
	}

	letGo() {
		if (this.held !== undefined) this.goTo(this.held);
	}

	/** Goes to a moment, in seconds, and plays on from there if the song plays. */
	goTo(seconds: number) {
		this.held = undefined;
		this.next = clampTime(this.mix, seconds);
		this.playedTo = this.next;
		if (this.chosen !== this.source) this.change();
		this.arrive();
		if (this.isOnHold) this.rest();
		this.show();
	}

	/** Has the song be silent, if it plays, until it is where it should go. */
	private rest() {
		this.stems?.leave();
		if (this.source.paused) return;
		this.goesOn = true;
		this.source.pause();
	}

	/** Has something else play the song from where it goes next. */
	private change() {
		this.rest();
		this.source = this.chosen;
		if (this.source !== sound) trouble.hidden = true;
		// It may have failed meanwhile.
		else if (sound.error && this.next !== undefined) this.load(this.next);
	}

	/** Loads the mix's sound, whatever was there before, to be at a moment of it once the browser can. */
	private load(seconds: number) {
		clearTimeout(this.timer);
		this.taking?.abort();
		this.taking = undefined;
		if (this.isWhole) URL.revokeObjectURL(sound.src);
		this.isWhole = false;
		this.takesLeft = 2;
		trouble.hidden = true;
		this.next = seconds;
		sound.src = this.mix.sound;
	}

	/** Goes where the song should, once the browser can, and on from there. */
	private arrive(triesLeft = 100) {
		clearTimeout(this.timer);
		if (this.next === undefined || this.isHeld) return;
		if (this.source !== sound) this.source.currentTime = this.next;
		else if (!this.sendSound(this.next, triesLeft)) return;
		this.wait();
		this.next = undefined;
		this.goOn();
	}

	/** Sends the page's sound to a moment, once the browser can, and returns whether it is there. */
	private sendSound(seconds: number, triesLeft: number) {
		if (this.taking || sound.readyState === 0 || !trouble.hidden) return false;
		// WebKitGTK may not know yet how long the song is, and tells no one once it does. Sent past the end it knows, the
		// song would be over.
		const isKnown = sound.duration >= seconds;
		if (isKnown) sound.currentTime = seconds;
		// Another browser that can't go there stays where it is.
		if (isKnown && Math.abs(sound.currentTime - seconds) <= reach) return true;
		if (!this.isWhole) this.takeWhole();
		else if (triesLeft > 0) this.timer = setTimeout(() => this.arrive(triesLeft - 1), 50);
		else this.fail();
		return false;
	}

	/** Plays the song that waited, if it is to go on, and once it is at its place: a little might be heard of where it was. */
	private goOn() {
		if (this.goesOn && !this.isOnHold && !this.source.seeking) this.start();
	}

	/** Lets the song play. A browser that refuses leaves the button at Play; what goes wrong, an error event tells. */
	private start() {
		this.goesOn = false;
		this.wait();
		this.source.play().catch(() => this.show());
	}

	private wait() {
		this.from = this.seconds;
		this.waitsSince = performance.now();
	}

	/**
	 * Stops and starts a song that has stood still for a second though it says that it plays and has its sound: WebKitGTK
	 * may leave it so after a jump. Each time that this doesn't help it gets twice as long: headphones without a wire may
	 * take more than a second to start, and begin anew with each stop.
	 */
	private freeStuck() {
		const { from, mix, source } = this;
		if (from === undefined || source !== sound || !this.isPlaying || this.isOnHold) return;
		// On a slow connection Chromium waits until it has some four seconds.
		const enough = Math.min(from + 5, mix.seconds - 0.5);
		const { buffered } = sound;
		const parts = Array.from({ length: buffered.length }, (_, i) => [buffered.start(i), buffered.end(i)] as const);
		if (!parts.some(([start, end]) => start <= from && end >= enough)) this.waitsSince = performance.now();
		if (performance.now() - this.waitsSince < this.maxWait) return;
		this.maxWait *= 2;
		sound.pause();
		this.start();
	}

	/** Whether the song waits: for a hand to let go, for the whole file, or for the place where it should go. A browser that
	knows nothing of a sound yet would let its start be heard first. */
	private get isOnHold() {
		if (this.isHeld || this.source !== sound) return this.isHeld;
		return !!this.taking || (this.next !== undefined && (this.isWhole || sound.readyState === 0));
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
		if (this.from !== undefined && Math.abs(this.source.currentTime - this.from) > reach) {
			this.from = undefined;
			// What took longer to start may take as long the next time.
			if (performance.now() - this.waitsSince < patience) this.maxWait = patience;
		}
		this.tellPlayed();
		this.freeStuck();
		button.classList.toggle('waiting', this.isPlaying && !this.isHeld && this.speed === 0);
		setAttribute(button, 'aria-label', this.isPlaying ? 'Pause' : 'Play');

		this.onMove();
	}

	private tellPlayed() {
		const { from, playedTo, seconds } = this;
		// It is where the browser's own controls sent it before their event says so.
		if (from !== undefined || this.source.seeking) return;
		this.playedTo = seconds;
		// Once it stops it may turn out to be a little before where it seemed to be.
		if (seconds > playedTo) this.onPlayed(playedTo, seconds);
	}

	/** Tries again, with the whole file, if the sound failed: twice, as WebKitGTK may refuse that file at first. */
	private recover() {
		if (!sound.error || this.source !== sound) return;
		// Chromium has stopped a song that played by now.
		this.goesOn ||= button.classList.contains('playing');
		if (this.chosen !== sound) this.choose();
		else if (this.takesLeft > 0 && !isTooOld) this.takeWhole();
		else this.fail();
	}

	private fail() {
		this.pause();
		if (isTooOld) trouble.textContent = 'Update your browser to hear the song.';
		trouble.hidden = false;
		this.onFail();
	}

	/**
	 * Takes the sound's whole file first and plays that copy, the song waiting meanwhile: some servers can't send a part of
	 * a file, and from those Safari plays nothing and the other browsers can't go to a bar.
	 */
	private async takeWhole() {
		if (this.taking) return;
		const taking = new AbortController();
		this.taking = taking;
		this.takesLeft--;
		this.next ??= sound.currentTime;
		this.rest();
		const file = await fetch(this.mix.sound, { signal: taking.signal }).then(readFile).catch(() => undefined);
		// Another mix may play by now.
		if (this.taking !== taking) return;
		if (file) {
			this.isWhole = true;
			sound.src = URL.createObjectURL(file);
		} else if (this.source === sound) this.fail();
		this.taking = undefined;
	}
}

async function readFile(response: Response) {
	if (!response.ok) throw new Error(`The song's file answered ${response.status}.`);
	return response.blob();
}
