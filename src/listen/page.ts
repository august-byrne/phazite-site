// SPDX-License-Identifier: AGPL-3.0-or-later
// What the listening page's scripts share: they find what is on it (src/pages/listen.astro), make more of it, and take
// presses that belong together as one.

/** Whether little should move. */
export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** An element the page has. */
export function find<T extends Element = HTMLElement>(selector: string, within: ParentNode = document) {
	const element = within.querySelector<T>(selector);
	if (!element) throw new Error(`The page has no ${selector}.`);
	return element;
}

/** What a template holds, once more. */
export function clone(template: string) {
	return find<HTMLTemplateElement>(template).content.firstElementChild?.cloneNode(true) as HTMLElement;
}

/** Writes a text, where it isn't there already: what is asked for with each frame then costs nothing. */
export function setText(element: Element, text: string) {
	if (element.textContent !== text) element.textContent = text;
}

export function setAttribute(element: Element, name: string, value: string) {
	if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/** Makes a change that puts elements like those before in their place, and has the keyboard stay on the same one. */
export function keepFocus(change: () => void) {
	const focused = document.activeElement as HTMLElement | null;
	const id = focused?.closest('[id]')?.id;
	change();
	if (!focused || !id || focused.isConnected) return;
	const holder = document.getElementById(id);
	const alike = [...(holder?.querySelectorAll('button') ?? [])].find(
		({ className, dataset }) => className === focused.className && dataset.name === focused.dataset.name
	);
	(focused.id ? holder : alike)?.focus({ preventScroll: true });
}

//==============================================================================

/** How soon after a press another is one with it, in milliseconds, and how near, in pixels: as in a double click. */
const doubleTime = 500;
const doubleReach = 24;

/** The last press, or the first of several: when and where it was, and what it was on. And whether there is one more. */
const press = { time: 0, x: 0, y: 0, on: null as Element | null, isAgain: false };

/** Whether the press that is on is one with that before it. */
export function isPressedAgain() {
	return press.isAgain;
}

/** What a press is on: a control, or a picture that moves the song. */
function getControl({ target }: Event) {
	return (target as Element).closest?.('a, button, input, textarea, canvas') ?? null;
}

// The second press of a double click is for what the first was on, not for what that put there: Delete, where Save was.
function holdBack(event: Event) {
	if (getControl(event) === press.on) return;
	event.preventDefault();
	event.stopPropagation();
	// And so is one right after it.
	press.time = event.timeStamp;
}

document.addEventListener(
	'pointerdown',
	(event) => {
		if (!event.isPrimary) return;
		const { timeStamp: time, clientX: x, clientY: y } = event;
		press.isAgain = !!press.on && time - press.time < doubleTime && Math.hypot(x - press.x, y - press.y) < doubleReach;
		if (press.isAgain) holdBack(event);
		else Object.assign(press, { time, x, y, on: getControl(event) });
	},
	{ capture: true }
);
for (const type of ['mousedown', 'click'] as const)
	document.addEventListener(
		type,
		(event) => {
			// One with the keyboard, or held longer, is a press of its own.
			if (press.isAgain && event.detail > 0 && event.timeStamp - press.time < doubleTime) holdBack(event);
		},
		{ capture: true }
	);
// Once the page scrolls, by a finger or the wheel, the next press is for what is there now.
for (const type of ['pointercancel', 'wheel'] as const)
	document.addEventListener(type, () => Object.assign(press, { on: null, isAgain: false }), { capture: true, passive: true });

// Nor does Enter, while it is held, press what comes up next.
let enteredOn: EventTarget | null = null;
document.addEventListener(
	'keydown',
	(event) => {
		if (event.key !== 'Enter') return;
		if (!event.repeat) enteredOn = event.target;
		else if (event.target !== enteredOn) event.preventDefault();
	},
	{ capture: true }
);
