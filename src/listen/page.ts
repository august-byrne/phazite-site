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

/** Something on the page that shows an item, and changes with it. */
export interface Shown<T> {
	readonly element: HTMLElement;
	show(item: T): void;
}

/** Shows each item in a view, the same as before for one with the same key. Returns the views, in the items' order. */
export function showEach<T>(
	items: readonly T[],
	before: ReadonlyMap<string, Shown<T>>,
	getKey: (item: T) => string,
	make: (item: T) => Shown<T>
): ReadonlyMap<string, Shown<T>> {
	const views = new Map<string, Shown<T>>();
	for (const item of items) {
		const key = getKey(item);
		const view = before.get(key) ?? make(item);
		view.show(item);
		views.set(key, view);
	}
	return views;
}

/** The same, with the views in an element, in the items' order. */
export function showEachIn<T>(element: Element, ...[items, before, ...rest]: Parameters<typeof showEach<T>>) {
	const views = showEach(items, before, ...rest);
	setChildren(
		element,
		[...views.values()].map(({ element }) => element)
	);
	return views;
}

/** Makes a change that may move elements, which then have the keyboard no more, and has it stay on the same one. */
export function keepFocus(change: () => void) {
	const focused = document.activeElement as HTMLElement | null;
	change();
	if (focused?.isConnected && document.activeElement === document.body) focused.focus({ preventScroll: true });
}

/** How much room what is brought into view has around it at least, in pixels, as in listen.css (scroll-padding). */
const roomAround = 12;

/**
 * Scrolls the page until something on it is in view whole, if it isn't, or from its top, where it is too high for that:
 * below the header, and above the dock and a keyboard on the screen. The browser's own scrollIntoView() doesn't do: an
 * iPhone's counts what Safari's bars cover as in view, and leaves the end of it behind the dock.
 */
export function bringIntoView(element: Element, behavior: ScrollBehavior = 'auto') {
	if (element.getClientRects().length === 0) return;
	const { top, bottom } = element.getBoundingClientRect();
	const { offsetTop, height } = visualViewport ?? { offsetTop: 0, height: innerHeight };
	const header = find('header');
	// In a low window it goes with the page, and covers nothing.
	const covered = getComputedStyle(header).position === 'sticky' ? header.getBoundingClientRect().bottom : 0;
	const first = Math.max(covered, offsetTop) + roomAround;
	const last = Math.min(find('.dock').getBoundingClientRect().top, offsetTop + height) - roomAround;
	// Down to its end, though not past its top, or up to its top, though not past its end; or it is in view.
	const [, by] = [0, top - first, bottom - last].sort((a, b) => a - b);
	if (by) scrollBy({ top: by, behavior });
}

/** Has a form be sent with Ctrl or Cmd and Enter, and cancelled with Escape. */
export function takeKeys(form: HTMLElement, send: () => void, cancel: () => void) {
	form.addEventListener('keydown', (event) => {
		const isSent = event.key === 'Enter' && (event.ctrlKey || event.metaKey);
		if (event.isComposing || !(isSent || event.key === 'Escape')) return;
		// Or else Firefox would press the button that has the keyboard then, with the same key.
		event.preventDefault();
		if (isSent) send();
		else cancel();
	});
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
