// SPDX-License-Identifier: AGPL-3.0-or-later
// What a finger, or the mouse, does on a picture of the listening page: it taps, or it drags sideways and lets go.

/** How far one moves, in pixels, before it drags: a finger that taps moves a little too. */
const slack = { mouse: 3, touch: 6 };
/** How fast one lets go is how fast it was in this time before, in milliseconds. One that rested this long has no speed. */
const lastMoments = 100;
const restTime = 50;

export interface Hand {
	/** It is down. */
	press(event: PointerEvent): void;
	/** It begins to drag. */
	take(): void;
	/** It went on by this many pixels, to the right or, below 0, to the left. */
	drag(by: number, event: PointerEvent): void;
	/** It let go after a drag, this fast, in pixels a millisecond, or left without having done anything. */
	drop(speed: number): void;
	tap(event: PointerEvent): void;
}

/** Has a hand follow the first finger on a picture, or the mouse's main button. */
export function followHand(picture: HTMLElement, hand: Hand) {
	let id: number | undefined;
	let start = { x: 0, y: 0 };
	let isTap = false;
	let isDrag = false;
	/** Up to where it has dragged, and where it was in its last moments. */
	let dragged = 0;
	let moves: { x: number; time: number }[] = [];
	const stop = () => {
		id = undefined;
		hand.drop(0);
	};

	picture.addEventListener('pointerdown', (event) => {
		// A second finger zooms the page with the first, wherever that is.
		if (id !== undefined || event.button !== 0 || !event.isPrimary) return;
		id = event.pointerId;
		picture.setPointerCapture(id);
		start = { x: event.clientX, y: event.clientY };
		isTap = true;
		isDrag = false;
		moves = [{ x: event.clientX, time: event.timeStamp }];
		hand.press(event);
	});

	picture.addEventListener('pointermove', (event) => {
		if (event.pointerId !== id) return;
		// The mouse let go of its button over another window, which kept that to itself.
		if (event.pointerType === 'mouse' && event.buttons === 0) return stop();
		const { clientX: x, timeStamp: time } = event;
		if (!isDrag) {
			const along = x - start.x;
			const across = event.clientY - start.y;
			const free = slack[event.pointerType === 'mouse' ? 'mouse' : 'touch'];
			if (Math.max(Math.abs(along), Math.abs(across)) <= free) return;
			isTap = false;
			// One that swipes up or down was meant for the page.
			if (Math.abs(along) <= Math.abs(across)) return;
			isDrag = true;
			dragged = start.x + Math.sign(along) * free;
			hand.take();
		}
		hand.drag(x - dragged, event);
		dragged = x;
		moves = [...moves.filter((move) => time - move.time < lastMoments), { x, time }];
	});

	picture.addEventListener('pointerup', (event) => {
		if (event.pointerId !== id) return;
		id = undefined;
		if (isTap) hand.tap(event);
		else hand.drop(isDrag ? getSpeed(moves, event.timeStamp) : 0);
	});
	// Only the second comes if the mouse was let go over another window and is back beside the picture.
	for (const type of ['pointercancel', 'lostpointercapture'] as const)
		picture.addEventListener(type, (event) => event.pointerId === id && stop());
	// A second finger, anywhere, is there to zoom the page with this one.
	window.addEventListener('pointerdown', (event) => id !== undefined && event.pointerId !== id && stop());
	// Or else Chrome takes a fast swipe for one that has the page scroll on, and the next tap anywhere for one to stop that.
	picture.addEventListener('touchmove', (event) => event.touches.length === 1 && event.preventDefault(), { passive: false });
	// A finger held here is not there for a menu.
	picture.addEventListener('contextmenu', (event) => id !== undefined && event.preventDefault());
}

function getSpeed(moves: { x: number; time: number }[], now: number) {
	const first = moves[0];
	const last = moves.at(-1);
	if (!first || !last || last.time === first.time || now - last.time > restTime) return 0;
	return (last.x - first.x) / (last.time - first.time);
}
