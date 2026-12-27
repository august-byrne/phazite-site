// SPDX-License-Identifier: AGPL-3.0-or-later
// The song on the listening page as the eye and the hand have it (Timeline.astro). A strip of it slides under a pointer
// as it plays, with its sections, its bars and the notes on it. A finger or the mouse drags the strip to the exact place,
// or throws it to run on. The map, a small picture of the whole song, is for going far at once.

import { followHand } from './hand';
import { find, isPressedAgain, reducedMotion, setAttribute, setText } from './page';
import { Picture } from './picture';
import type { Player } from './player';
import { countBars, describeBar, formatExactTime, getBarAt, getSectionAt, type Song } from './song';

/** How long a second of the song is on the strip, in pixels: a whole one for each picture of a screen that shows 60. */
const perSecond = 60;
/** How fast a hand lets go of a strip that runs on, in pixels a millisecond, and how soon that is a third as fast. */
const throwSpeed = 0.25;
const slowingTime = 325;
/** How long the strip takes to a place it is sent to, in milliseconds. */
const jumpTime = 250;
/** How long a tap on a song that plays may take, in milliseconds. Longer, a finger only rests there. */
const tapTime = 500;
/** How much of its colour the song has where it is still to come. */
const ahead = 0.6;

/** A note on the strip. */
export interface Mark {
	id: string;
	at: number;
}

/** Something on the strip that a tap goes to: a moment, and, if a note is there, which, and where it is drawn. */
interface Target {
	at: number;
	id?: string;
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export class Timeline {
	/** Called before a hand or a key moves the song: along the strip, or away, on the map. */
	onTake = (_way: 'along' | 'away') => {};
	/** Called when a note's mark is tapped, with the note's ID, and those of others right there, in turn. */
	onPick = (_ids: string[]) => {};

	private readonly strip = new Picture(find('#strip'), () => this.drawAnew());
	private readonly map = new Picture(find('#map'), () => this.drawAnew());
	private readonly slider = find<HTMLInputElement>('#place');
	private readonly levels: Uint8Array;
	/** How many levels a bar has. */
	private readonly slices: number;

	private marks: readonly Mark[] = [];
	/** Where the note being written goes. */
	private ring: number | undefined;
	private targets: Target[] = [];

	/** Where the song is shown, in seconds, and the time of the frame that showed it there. */
	private at = 0;
	private shownAt = 0;
	/** How far from there the strip was after the last jump, in seconds, and when that was. */
	private lag = 0;
	private jumpedAt = 0;
	/** What draws the next frame, what moves a strip that was thrown, and what lets go of one that the wheel moved. */
	private frame = 0;
	private running = 0;
	private wheel: ReturnType<typeof setTimeout> | undefined;
	/** Where the map, as it is drawn, has the song, in pixels. Nowhere if it has to be drawn anew. */
	private mapped: number | undefined;

	private readonly colours = new Map<string, string>();
	private font = '';
	private rem = 16;

	constructor(
		private readonly song: Song,
		private readonly player: Player
	) {
		this.levels = Uint8Array.from(atob(song.waveform), (letter) => letter.charCodeAt(0));
		this.slices = this.levels.length / countBars(song);

		this.listenToStrip();
		this.listenToMap();
		this.listenToSlider();
		document.fonts.addEventListener('loadingdone', () => this.readStyles());
		this.readStyles();
	}

	/** Shows the song where it is now: with each frame while it plays. */
	show() {
		const { player, song } = this;
		const { seconds } = player;
		const now = getFrameTime();
		const shown = this.getShown(now);
		// Firefox tells the time of a song that plays in steps of 40 ms. The strip goes evenly over them.
		const expected = this.at + (player.speed * (now - this.shownAt)) / 1000;
		const isEven = player.speed > 0 && Math.abs(seconds - expected) < 0.06;
		this.at = isEven ? expected + (seconds - expected) / 10 : seconds;
		this.shownAt = now;
		if (!player.isHeld && Math.abs(seconds - expected) > 0.3) this.jump(shown - this.at, now);

		const bar = getBarAt(song, seconds);
		const time = formatExactTime(seconds);
		setText(find('#bar'), `Bar ${bar}`);
		setText(find('#section'), getSectionAt(song, bar)?.name ?? '');
		setText(find('#time'), time);
		this.slider.value = String(bar);
		// What a screen reader says of it changes only with the bar while the song plays.
		const place = describeBar(song, bar);
		setAttribute(this.slider, 'aria-valuetext', player.isPlaying ? place : `${time}, ${place}`);

		this.draw();
	}

	/** Marks where the notes are, and, with a ring, where the one being written goes. */
	setMarks(marks: readonly Mark[], ring?: number) {
		this.marks = marks;
		this.ring = ring;
		this.mapped = undefined;
		// With what else moves meanwhile.
		cancelAnimationFrame(this.frame);
		this.frame = requestAnimationFrame(() => this.draw());
	}

	//==============================================================================
	// The hand, and the keys.

	private listenToStrip() {
		const { player, slider } = this;
		const { canvas } = this.strip;
		/** What the finger that is down came down on, which slides on while the song plays: something, or just a moment. */
		let targets: Target[] = [];
		let at = 0;
		let pressedAt = 0;
		/** Whether it stopped a strip that ran, or came right after a tap on something that has slid from under it since. */
		let isCaught = false;
		let isAgain = false;
		followHand(canvas, {
			press: (event) => {
				this.stopRunning();
				isCaught = player.isHeld;
				pressedAt = event.timeStamp;
				isAgain = isPressedAgain() && targets.length > 0;
				if (isAgain) return;
				targets = this.findTargets(event);
				at = targets[0]?.at ?? this.findMoment(event);
			},
			take: () => {
				this.onTake('along');
				// From what the finger has under it, though the strip may be sliding to a place still.
				const shown = this.getShown(getFrameTime());
				this.lag = 0;
				player.holdAt(shown);
			},
			drag: (by) => player.holdAt(player.seconds - by / perSecond),
			drop: (speed) => {
				if (Math.abs(speed) >= throwSpeed && !reducedMotion.matches) this.run(-speed);
				else player.letGo();
			},
			tap: (event) => {
				if (isCaught) player.letGo();
				else if (!isAgain && (!player.isPlaying || event.timeStamp - pressedAt < tapTime)) this.goThere(at, targets);
			},
		});
		canvas.addEventListener('pointermove', (event) => {
			canvas.style.cursor = event.buttons === 0 && this.findTargets(event).length > 0 ? 'pointer' : '';
		});
		// The arrow keys go on from where it was pressed, but a listener who writes goes on writing.
		canvas.addEventListener('mousedown', (event) => {
			event.preventDefault();
			if (document.activeElement?.matches('input:not(#place), textarea')) return;
			slider.focus({ preventScroll: true });
			// Which shows once a key is used, not with a tap.
			slider.classList.add('pressed');
		});
		for (const type of ['keydown', 'blur']) slider.addEventListener(type, () => slider.classList.remove('pressed'));
		// Two fingers on a trackpad, or the wheel with Shift, along the song. Up and down stays the page's.
		canvas.addEventListener(
			'wheel',
			(event) => {
				const along = event.deltaX || (event.shiftKey ? event.deltaY : 0);
				if (event.ctrlKey || event.buttons !== 0 || along === 0 || Math.abs(along) < Math.abs(event.deltaY)) return;
				event.preventDefault();
				this.stopRunning();
				if (!player.isHeld) this.onTake('along');
				player.holdAt(player.seconds + (along * (event.deltaMode === 0 ? 1 : 16)) / perSecond);
				this.wheel = setTimeout(() => player.letGo(), 150);
			},
			{ passive: false }
		);
		// Out of sight nothing runs on, and the song would wait for it.
		document.addEventListener('visibilitychange', () => {
			this.stopRunning();
			player.letGo();
		});
	}

	private stopRunning() {
		cancelAnimationFrame(this.running);
		clearTimeout(this.wheel);
	}

	/** Has a strip that was thrown run on and slow down, until it is as slow as the song plays, or almost rests. */
	private run(speed: number) {
		const { player } = this;
		const from = player.seconds;
		const start = performance.now();
		const slowest = player.isPlaying ? perSecond / 1000 : 0.01;
		const step = (now: number) => {
			// The song may have been sent elsewhere.
			if (!player.isHeld) return;
			const left = Math.exp(-Math.max(now - start, 0) / slowingTime);
			const at = from + (speed * slowingTime * (1 - left)) / perSecond;
			player.holdAt(at);
			// It ends where the song does, too.
			if (Math.abs(speed) * left <= slowest || player.seconds !== at) player.letGo();
			else this.running = requestAnimationFrame(step);
		};
		this.running = requestAnimationFrame(step);
	}

	private goThere(at: number, targets: Target[]) {
		const ids = targets.map(({ id }) => id).filter((id) => id !== undefined);
		if (ids.length > 0) return this.onPick(ids);
		this.onTake('along');
		this.player.goTo(at);
	}

	/** The moment under a finger on the strip. */
	private findMoment(event: PointerEvent) {
		const box = this.strip.canvas.getBoundingClientRect();
		const away = event.clientX - box.left - box.width / 2;
		return this.getMiddle(this.getShown(getFrameTime())) + away / perSecond;
	}

	/** What is under a finger on the strip: the nearest note, then others there, in turn, or a section's or a bar's start. */
	private findTargets(event: PointerEvent) {
		const box = this.strip.canvas.getBoundingClientRect();
		const x = event.clientX - box.left;
		const y = event.clientY - box.top;
		const under = this.targets.filter(({ left, right, top, bottom }) => x >= left && x < right && y >= top && y < bottom);
		const notes = under.filter(({ id }) => id !== undefined);
		if (notes.length === 0) return under.slice(-1);
		const distances = notes.map(({ left, right }) => Math.abs((left + right) / 2 - x));
		const nearest = distances.indexOf(Math.min(...distances));
		return [...notes.slice(nearest), ...notes.slice(0, nearest)];
	}

	/** On the map the song goes where the finger is. */
	private listenToMap() {
		const { player, song } = this;
		const { canvas } = this.map;
		const toTime = (event: PointerEvent) => {
			const box = canvas.getBoundingClientRect();
			return ((event.clientX - box.left) / box.width) * song.seconds;
		};
		followHand(canvas, {
			press: (event) => {
				this.stopRunning();
				player.letGo();
				this.onTake('away');
				// A finger may still swipe up or down, or zoom the page with another.
				if (event.pointerType === 'mouse') player.holdAt(toTime(event));
			},
			take: () => {},
			drag: (_by, event) => player.holdAt(toTime(event)),
			drop: () => player.letGo(),
			tap: (event) => player.goTo(toTime(event)),
		});
		canvas.addEventListener('mousedown', (event) => event.preventDefault());
	}

	/** The arrow keys go a bar on or back, with Shift a tenth of a second, and Page Up and Page Down a section. */
	private listenToSlider() {
		const { song, player, slider } = this;
		const go = (seconds: number) => {
			this.onTake('along');
			player.goTo(seconds);
		};
		const goToBar = (bar: number) => go(song.bars[bar - 1] ?? 0);
		slider.addEventListener('input', () => goToBar(Number(slider.value)));
		slider.addEventListener('keydown', (event) => {
			const bar = getBarAt(song, player.seconds);
			const isOn = event.key === 'ArrowRight' || event.key === 'ArrowUp';
			if (event.shiftKey && event.key.startsWith('Arrow')) go(player.seconds + (isOn ? 0.1 : -0.1));
			else if (event.key === 'PageDown') goToBar(song.sections.find((section) => section.bar > bar)?.bar ?? countBars(song));
			else if (event.key === 'PageUp') goToBar(song.sections.findLast((section) => section.bar < bar)?.bar ?? 1);
			// The slider stays at its first bar and tells no one, but the song may have to go back to where that starts.
			else if (bar === 1 && ['ArrowLeft', 'ArrowDown', 'Home'].includes(event.key)) goToBar(1);
			else return;
			event.preventDefault();
		});
	}

	//==============================================================================
	// Where the strip is.

	/** Has the strip go to where the song jumped, from the side it came from, instead of being there at once. */
	private jump(from: number, now: number) {
		if (reducedMotion.matches) return;
		const half = this.strip.width / 2 / perSecond;
		this.lag = Math.min(Math.max(from, -half), half);
		this.jumpedAt = now;
	}

	/** The moment that is under the pointer in a frame. */
	private getShown(now: number) {
		const left = Math.max(1 - (now - this.jumpedAt) / jumpTime, 0);
		return this.at + this.lag * left ** 3;
	}

	/**
	 * The moment in the middle of the strip: the one under the pointer. But where little should move, the strip goes on only
	 * a bar at a time while the song plays, or half its width in a longer one, and the pointer goes through that.
	 */
	private getMiddle(shown: number) {
		const { at, player, song } = this;
		if (!reducedMotion.matches || !player.isPlaying || player.isHeld) return shown;
		const start = song.bars[getBarAt(song, at) - 1] ?? 0;
		const half = this.strip.width / 2 / perSecond;
		return start + Math.max(Math.floor((at - start) / half), 0) * half;
	}

	//==============================================================================
	// Drawing.

	/** Draws the song now, and with each frame until the strip is where the song jumped. */
	private draw() {
		cancelAnimationFrame(this.frame);
		const shown = this.getShown(getFrameTime());
		if (shown !== this.at) this.frame = requestAnimationFrame(() => this.draw());
		this.drawStrip(shown);
		this.drawMap();
	}

	private drawAnew() {
		this.mapped = undefined;
		this.draw();
	}

	private drawStrip(shown: number) {
		const { strip, song, rem } = this;
		if (!strip.begin()) return;
		const { context, width, height } = strip;
		const middle = this.getMiddle(shown);
		// All of it moves by the screen's own pixels, together.
		const toX = (at: number) => strip.snap(width / 2) + strip.snap(at * perSecond) - strip.snap(middle * perSecond);
		const pointer = toX(shown);
		const first = getBarAt(song, middle - width / 2 / perSecond);
		const last = getBarAt(song, middle + width / 2 / perSecond);
		// From the top: the sections' names, the sound, and a row with the notes and the bars' numbers.
		const top = song.sections.length > 0 ? 1.5 * rem : 0;
		const foot = height - 1.875 * rem;
		this.targets = [];

		context.font = `500 ${0.75 * rem}px ${this.font}`;
		for (let bar = first; bar <= last; ++bar) {
			this.drawWave(bar, toX, pointer, top + 0.25 * rem, foot - 0.25 * rem);
			this.drawNumber(bar, toX, foot);
		}
		context.font = `600 ${0.8125 * rem}px ${this.font}`;
		song.sections.forEach((_, index) => this.drawSection(index, toX, top));
		this.drawMarks(toX, top, foot);

		context.fillStyle = this.getColour('text-bright');
		context.fillRect(pointer - 1, 0, 2, foot);
		if (this.ring !== undefined) this.drawRing(this.ring, toX(this.ring), foot);
	}

	/** Draws how loud a bar is, slice by slice, paler where it is still to come. */
	private drawWave(bar: number, toX: (at: number) => number, pointer: number, top: number, bottom: number) {
		const { strip, song, slices } = this;
		const { context } = strip;
		const start = song.bars[bar - 1] ?? 0;
		const length = ((song.bars[bar] ?? start) - start) / slices;
		const thick = Math.max(strip.snap(length * perSecond * 0.66), 1);
		context.fillStyle = this.getColour(bar);
		for (const isAhead of [false, true]) {
			context.globalAlpha = isAhead ? ahead : 1;
			context.beginPath();
			for (let slice = 0; slice < slices; ++slice) {
				const x = toX(start + slice * length);
				if (x >= pointer !== isAhead) continue;
				const level = (this.levels[(bar - 1) * slices + slice] ?? 0) / 255;
				strip.addLine(x, (top + bottom) / 2, thick, Math.max((level * (bottom - top)) / 2, 1));
			}
			context.fill();
		}
		context.globalAlpha = 1;
	}

	/** Draws where a bar starts, with its number, if there is room for that. */
	private drawNumber(bar: number, toX: (at: number) => number, foot: number) {
		const { rem, song } = this;
		const { context, height } = this.strip;
		const at = song.bars[bar - 1] ?? 0;
		const next = song.bars[bar] ?? at;
		const left = toX(at);
		this.targets.push({ left, right: toX(next), top: foot, bottom: height, at });
		// Every one, or every 2nd, 4th, and so on. Bars as long as each other may differ by a rounding error.
		const every = 2 ** Math.max(Math.ceil(Math.log2((2 * rem) / ((next - at) * perSecond)) - 0.01), 0);
		if ((bar - 1) % every !== 0) return;
		context.fillStyle = this.getColour('control-border');
		context.fillRect(left, foot, 1, 0.5 * rem);
		context.fillStyle = this.getColour('text-muted');
		context.fillText(String(bar), left + 0.25 * rem, height - 0.5 * rem);
	}

	/** Draws a section's name on a tag at its start, or, once that is out of view, at the edge, and a line over all of it. */
	private drawSection(index: number, toX: (at: number) => number, height: number) {
		const { rem, song } = this;
		const { context, width } = this.strip;
		const { bar, name } = song.sections[index] as Song['sections'][number];
		const next = song.sections[index + 1]?.bar ?? countBars(song) + 1;
		const at = song.bars[bar - 1] ?? 0;
		const left = Math.max(toX(at), 0);
		const right = Math.min(toX(song.bars[next - 1] ?? at), width);
		if (right <= left) return;

		const tag = Math.min(context.measureText(name).width + rem, right - left);
		context.fillStyle = this.getColour(bar);
		context.fillRect(left, 0, right - left, 3);
		context.fillRect(left, 0, tag, height);
		context.save();
		context.beginPath();
		context.rect(left, 0, tag, height);
		context.clip();
		context.fillStyle = '#000';
		context.fillText(name, left + 0.5 * rem, 1.0625 * rem);
		context.restore();
		this.targets.push({ left, right: left + tag, top: 0, bottom: height, at });
	}

	/** Draws the notes' marks: a line for each, and a dot, or one with their number for some that are close to each other. */
	private drawMarks(toX: (at: number) => number, top: number, foot: number) {
		const { rem, strip } = this;
		const { context } = strip;
		const dots: { first: number; last: number; count: number }[] = [];
		context.fillStyle = this.getColour('link');
		for (const { at, id } of this.marks) {
			const x = toX(at);
			if (!this.addMark(x, foot, at, id)) continue;
			context.fillRect(x - 0.5, top, 1, foot - top);
			const dot = dots.at(-1);
			if (dot && x - dot.first < 0.625 * rem) Object.assign(dot, { last: x, count: dot.count + 1 });
			else dots.push({ first: x, last: x, count: 1 });
		}
		context.font = `700 ${0.625 * rem}px ${this.font}`;
		for (const { first, last, count } of dots) {
			const x = (first + last) / 2;
			context.fillStyle = this.getColour('link');
			strip.drawDot(x, foot + 0.4375 * rem, (count > 1 ? 0.4375 : 0.3125) * rem);
			if (count === 1) continue;
			context.fillStyle = this.getColour('surface');
			context.fillText(String(count), x - context.measureText(String(count)).width / 2, foot + 0.65625 * rem);
		}
	}

	/** Draws a ring where the note goes that is being written. */
	private drawRing(at: number, x: number, foot: number) {
		const { rem, strip } = this;
		if (!this.addMark(x, foot, at)) return;
		strip.context.fillStyle = this.getColour('link');
		strip.drawDot(x, foot + 0.4375 * rem, 0.3125 * rem);
		strip.context.fillStyle = this.getColour('surface');
		strip.drawDot(x, foot + 0.4375 * rem, 0.1875 * rem);
	}

	/** Has a tap around there go to a note, or to where one is being written. Says whether that is in view. */
	private addMark(x: number, foot: number, at: number, id?: string) {
		const { width, height } = this.strip;
		const reach = 0.875 * this.rem;
		if (x < -reach || x > width + reach) return false;
		this.targets.push({ at, id, left: x - reach, right: x + reach, top: foot, bottom: height });
		return true;
	}

	/** Draws the whole song, with a frame around what the strip shows of it, if that is elsewhere now. */
	private drawMap() {
		const { map, rem, slices, song } = this;
		const toX = (at: number) => (at / song.seconds) * map.width;
		const place = map.snap(toX(this.at));
		if (place === this.mapped) return;
		this.mapped = place;
		if (!map.begin()) return;
		const { context, width, height } = map;
		const pitch = 3;
		const middle = height / 2;
		for (let x = 0; x < toX(song.bars.at(-1) ?? 0); x += pitch) {
			const at = (x / width) * song.seconds;
			const bar = getBarAt(song, at);
			const start = song.bars[bar - 1] ?? 0;
			const length = ((song.bars[bar] ?? start) - start) / slices;
			const slice = (bar - 1) * slices + Math.floor((at - start) / length);
			const count = Math.ceil(((pitch / width) * song.seconds) / length);
			const level = Math.max(...this.levels.subarray(slice, slice + count), 0) / 255;
			context.fillStyle = this.getColour(bar);
			context.globalAlpha = x < place ? 1 : ahead;
			context.beginPath();
			map.addLine(x, middle, 2, Math.max(level * (middle - 0.625 * rem), 1));
			context.fill();
		}
		context.globalAlpha = 1;
		context.fillStyle = this.getColour('link');
		for (const { at } of this.marks) map.drawDot(toX(at), height - 0.4375 * rem, 2);

		if (this.strip.width === 0) {
			// Among the notes there is no strip, and this is the pointer.
			context.fillStyle = this.getColour('text-bright');
			context.fillRect(Math.min(Math.max(place - 1, 0), width - 2), 0, 2, height);
			return;
		}
		const half = toX(this.strip.width / 2 / perSecond);
		const left = Math.max(place - half, 1);
		context.strokeStyle = this.getColour('text-bright');
		context.lineWidth = 2;
		context.beginPath();
		map.addBox(left, 1, Math.min(place + half, width - 1) - left, height - 2, 4);
		context.stroke();
	}

	/** A bar's colour, which is its section's, or one of the page's. */
	private getColour(of: number | string) {
		const name = typeof of === 'string' ? `--pz-${of}` : `--section-${getSectionAt(this.song, of)?.colour ?? 'skyBlue'}`;
		return this.colours.get(name) ?? '';
	}

	private readStyles() {
		const styles = getComputedStyle(this.strip.canvas);
		const sections = ['orange', 'skyBlue', 'bluishGreen', 'yellow', 'blue', 'vermilion', 'reddishPurple', 'gray'];
		const others = ['text-bright', 'text-muted', 'surface', 'link', 'control-border'];
		for (const name of [...sections.map((colour) => `--section-${colour}`), ...others.map((colour) => `--pz-${colour}`)])
			this.colours.set(name, styles.getPropertyValue(name));
		this.font = styles.fontFamily;
		this.rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
		this.drawAnew();
	}
}

/** The time of the picture that the screen shows next, in milliseconds: even, unlike when a script comes to draw it. */
function getFrameTime() {
	return Number(document.timeline.currentTime);
}
