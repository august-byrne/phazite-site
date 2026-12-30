// SPDX-License-Identifier: AGPL-3.0-or-later
// What the listening page's scripts share: they find what is on it (ListeningPage.astro), make more of it, wait for the
// end of a press, and take presses that belong together as one.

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

/** Has an element hold these, in this order. Those it has so already don't move, and keep the keyboard and a selection. */
export function setChildren(element: Element, children: readonly Element[]) {
	for (const child of [...element.children]) if (!children.includes(child)) child.remove();
	let next = element.firstElementChild;
	for (const child of children) {
		if (child === next) next = next.nextElementSibling;
		else element.insertBefore(child, next);
	}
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

/** How soon after a finger goes up its click comes, in milliseconds, if one does. */
const clickTime = 350;

/** The fingers and buttons that are down, and what waits for the end of a press: for its click, which comes last. */
const down = new Set<number>();
const waiting = new Set<() => void>();
let isPressed = false;
let untilEnd: ReturnType<typeof setTimeout> | undefined;

/** Does something at once, or, while something is pressed, right after the click that ends that. */
export function whenLetGo(act: () => void) {
	if (isPressed) waiting.add(act);
	else act();
}

/** Has the press be over after so many milliseconds, if there is none then. */
function endPress(wait: number) {
	clearTimeout(untilEnd);
	untilEnd = setTimeout(() => {
		if (down.size > 0) return;
		isPressed = false;
		const acts = [...waiting];
		waiting.clear();
		for (const act of acts) act();
	}, wait);
}

window.addEventListener(
	'pointerdown',
	({ pointerId }) => {
		down.add(pointerId);
		isPressed = true;
	},
	{ capture: true }
);
for (const type of ['pointerup', 'pointercancel'] as const)
	window.addEventListener(
		type,
		({ pointerId }) => {
			down.delete(pointerId);
			endPress(clickTime);
		},
		{ capture: true }
	);
window.addEventListener('click', () => endPress(0), { capture: true });
// The browser's own menu, where it opens with the press, keeps to itself that the button goes up.
window.addEventListener(
	'contextmenu',
	() => {
		down.clear();
		endPress(0);
	},
	{ capture: true }
);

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

/** What a press is on: a control, with its label, or a picture that moves the song. */
function getControl({ target }: Event) {
	const element = target as Element;
	return element.closest?.('label') ?? element.closest?.('a, button, input, textarea, canvas') ?? null;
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
