// SPDX-License-Identifier: AGPL-3.0-or-later
// As much of a browser's page as the scripts in components/ need, so that the tests can run them without a browser.

/** An element. Only what is put in as text shows as text. */
export class Thing {
	inside = [];
	listeners = {};
	style = {};
	constructor(tag, text) {
		this.tag = tag;
		if (text !== undefined) this.textContent = text;
	}
	append(...things) {
		this.inside.push(...things);
	}
	addEventListener(name, listener) {
		this.listeners[name] = listener;
	}
	setAttribute() {}
	set textContent(text) {
		this.inside = [String(text)];
	}
	get textContent() {
		return this.inside.map((thing) => thing.textContent ?? thing).join('');
	}
	find(tag) {
		const things = this.inside.filter((thing) => thing instanceof Thing);
		return things.flatMap((thing) => [...(thing.tag === tag ? [thing] : []), ...thing.find(tag)]);
	}
}

let runs = 0;
/** Runs a script of components/ in a page that has these elements, by their IDs, and says what the script made of the one
that has its name. `others` stand in for what else it uses of a browser's. */
export async function runScript(name, elements = {}, others = {}) {
	const place = new Thing('div');
	const inPage = new Map(Object.entries({ ...elements, [name]: place }));
	const document = { getElementById: (id) => inPage.get(id) ?? null, createElement: (tag) => new Thing(tag) };
	const before = {};
	for (const [key, value] of Object.entries({ document, ...others })) {
		before[key] = globalThis[key];
		globalThis[key] = value;
	}
	try {
		await import(`../components/${name}.ts?${++runs}`);
	} finally {
		Object.assign(globalThis, before);
	}
	return place;
}
