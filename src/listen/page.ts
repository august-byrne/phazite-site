// SPDX-License-Identifier: AGPL-3.0-or-later
// What the listening page's scripts share: they find what is on it (src/pages/listen.astro), and make more of it.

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
