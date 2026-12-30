// SPDX-License-Identifier: AGPL-3.0-or-later
// Draws what everyone's usage numbers come to (Summary, src/shown.ts), which the server writes into the page.

import { parts, type Summary } from '../src/shown.ts';

const names: Record<string, string> = readData('names');
const usage: Summary = readData('data');
const place = document.getElementById('usage')!;

if (usage.days.length === 0) {
	place.append(make('p', {}, 'There are no numbers yet.'));
} else if (usage.people === 0) {
	const when = make('p', {}, `There are no numbers from the 30 days until ${writeDay(usage.to, 'numeric')}.`);
	place.append(when, makeDays());
} else {
	const when = make('p', {}, `The 30 days until ${writeDay(usage.to, 'numeric')}:`);
	place.append(when, makeTiles(), makeDays(), makeParts(), makeCommands(), makeVersions(), makeSystems());
}

function readData(id: string) {
	return JSON.parse(document.getElementById(id)!.textContent!);
}

//==============================================================================

function makeTiles() {
	const days = fillDays().filter(({ day }) => day >= usage.from);
	const people = days.reduce((all, day) => all + day.people, 0);
	const minutes = usage.parts.reduce((all, part) => all + part.minutes, 0);
	return make(
		'div',
		{ class: 'tiles' },
		makeTile('People a day', write(people / days.length), 'on average'),
		makeTile('Time in a day', writeMinutes(minutes / usage.people), 'with the mouse or the keys in use'),
		makeTile(
			'Days without a crash',
			writeShare(usage.people - usage.crashed),
			`of ${write(usage.people)} days of use`
		)
	);
}

function makeTile(name: string, figure: string, about: string) {
	return make('section', {}, make('h2', {}, name), make('strong', { class: 'figure' }, figure), make('p', {}, about));
}

/** How many people sent their numbers, day after day. */
function makeDays() {
	const chart = make('div', { class: 'line' });
	const about = 'In up to 90 days. The newest still grow, as Phazite sends a day once it is over.';
	const rows = fillDays().map(({ day, people }) => [writeDay(day), write(people)]);
	const section = makeSection('People a day', about, chart, makeTable(['Day', 'People'], rows.reverse()));
	new ResizeObserver(() => drawDays(chart)).observe(chart);
	return section;
}

function makeParts() {
	const minutes = usage.parts.reduce((all, part) => all + part.minutes, 0);
	if (minutes === 0) return makeSection('Where the time goes', 'Nothing has come yet.');
	const known = usage.parts.map(({ part, ...counts }) => ({ name: parts[part] ?? part, ...counts }));
	known.sort((a, b) => b.minutes - a.minutes);
	const bars = known.map(({ name, minutes: own }) => ({ name, share: own / minutes }));
	const rows = known.map(({ name, minutes, people }) => [name, writeMinutes(minutes / usage.people), writeShare(people)]);
	return makeSection(
		'Where the time goes',
		'By the part of the window that was used.',
		makeBars(bars),
		makeTable(['Part', 'Time in a day', 'Used on'], rows)
	);
}

/** Only what this page knows by name, so that nobody can write on it. */
function makeCommands() {
	const known = usage.commands.filter(({ command }) => Object.hasOwn(names, command));
	if (known.length === 0) return makeSection('Commands', 'Nothing has come yet.');
	const describe = ({ command, people, times }: Summary['commands'][number]) =>
		[names[command]!, writeShare(people), write(times / people)] as const;
	const bars = known.slice(0, 15).map(({ command, people }) => ({ name: names[command]!, share: people / usage.people }));
	const missing = usage.commands.length - known.length;
	const more = missing === 1 ? 'One more is new, so this page has no name for it yet.' : `${write(missing)} more are new, so this page has no names for them yet.`;
	return makeSection(
		'Commands',
		`On how many of the days each was used.${missing > 0 ? ` ${more}` : ''}`,
		makeBars(bars),
		makeTable(['Command', 'Used on', 'Times then'], known.map(describe), known.length > bars.length ? 'All of them, as a table' : undefined)
	);
}

function makeVersions() {
	const rows = usage.versions.map(({ version, people, crashed }) => [version, writeShare(people), writeShare(people - crashed, people)]);
	const bars = usage.versions.map(({ version, people }) => ({ name: version, share: people / usage.people }));
	return makeSection('Versions', undefined, makeBars(bars), makeTable(['Version', 'Days', 'Without a crash'], rows));
}

function makeSystems() {
	const bars = usage.systems.map(({ system, people }) => ({ name: system, share: people / usage.people }));
	return makeSection('Systems', undefined, makeBars(bars));
}

//==============================================================================

function makeSection(name: string, about: string | undefined, ...rest: HTMLElement[]) {
	const id = `about-${name.toLowerCase().replaceAll(' ', '-')}`;
	return make(
		'section',
		{ 'aria-labelledby': id },
		make('h2', { id }, name),
		...(about ? [make('p', {}, about)] : []),
		...rest
	);
}

function makeBars(bars: { name: string; share: number }[]) {
	const longest = Math.max(...bars.map(({ share }) => share));
	return make(
		'ul',
		{ class: 'bars' },
		...bars.map(({ name, share }) => {
			const bar = make('i');
			bar.style.width = `${(share / longest) * 100}%`;
			return make('li', {}, make('span', {}, name, make('b', {}, writePart(share))), bar);
		})
	);
}

function makeTable(titles: string[], rows: (readonly string[])[], name = 'As a table') {
	const head = make('tr', {}, ...titles.map((title) => make('th', { scope: 'col' }, title)));
	const body = rows.map((row) => make('tr', {}, ...row.map((text) => make('td', {}, text))));
	const table = make('table', {}, make('thead', {}, head), make('tbody', {}, ...body));
	// It scrolls, with the keys too.
	const place = make('div', { class: 'wide', tabindex: '0', role: 'group', 'aria-label': titles.join(', ') }, table);
	return make('details', {}, make('summary', {}, name), place);
}

//==============================================================================

/** The line, with the days along its bottom, and what a day has under the pointer, a finger or the arrow keys. */
function drawDays(chart: HTMLElement) {
	const { clientWidth: width, clientHeight: height } = chart;
	const days = fillDays();
	const most = getRound(Math.max(...days.map(({ people }) => people)));
	// As much on the left as the longest number takes.
	const [left, right, top, bottom] = [write(most).length * 7 + 10, 12, 12, 24];
	const toX = (index: number) => left + (index / Math.max(days.length - 1, 1)) * (width - left - right);
	const toY = (people: number) => height - bottom - (people / most) * (height - top - bottom);
	const points = days.map(({ people }, index) => `${toX(index)},${toY(people)}`);
	const last = days.length - 1;

	const svg = makeShape('svg', { viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
	for (const people of [0, most / 2, most]) {
		const y = Math.round(toY(people)) + 0.5;
		svg.append(makeShape('line', { class: 'grid', x1: left, x2: width - right, y1: y, y2: y }));
		svg.append(makeShape('text', { x: left - 8, y: y + 4, 'text-anchor': 'end' }, write(people)));
	}
	const [first, end] = [days[0]!, days[last]!];
	svg.append(makeShape('text', { x: left, y: height - 6 }, writeDay(first.day)));
	if (last > 0) svg.append(makeShape('text', { x: width - right, y: height - 6, 'text-anchor': 'end' }, writeDay(end.day)));
	const floor = toY(0);
	svg.append(makeShape('polygon', { class: 'wash', points: `${toX(0)},${floor} ${points.join(' ')} ${toX(last)},${floor}` }));
	svg.append(makeShape('polyline', { class: 'path', points: points.join(' ') }));
	const cross = makeShape('line', { class: 'cross', y1: top, y2: height - bottom, visibility: 'hidden' });
	const dot = makeShape('circle', { class: 'dot', r: 5 });
	svg.append(cross, dot);
	const tip = make('div', { class: 'tip', hidden: '' });

	const show = (index: number, isPointed: boolean) => {
		const { day, people } = days[index]!;
		const x = toX(index);
		set(dot, { cx: x, cy: toY(people) });
		set(cross, { x1: x, x2: x, visibility: isPointed ? 'visible' : 'hidden' });
		tip.hidden = !isPointed;
		tip.replaceChildren(make('strong', {}, `${write(people)} ${people === 1 ? 'person' : 'people'}`), writeDay(day));
		const at = Math.min(Math.max(x - tip.offsetWidth / 2, 0), width - tip.offsetWidth);
		tip.style.transform = `translate(${at}px, ${-tip.offsetHeight / 2}px)`;
		pointed = isPointed ? index : last;
	};
	let pointed = last;
	const point = ({ clientX }: PointerEvent) => {
		const at = (clientX - chart.getBoundingClientRect().left - left) / (width - left - right);
		show(Math.min(Math.max(Math.round(at * last), 0), last), true);
	};
	chart.replaceChildren(svg, tip);
	set(chart, { tabindex: 0, role: 'img', 'aria-label': describeDays(days) });
	chart.onpointermove = chart.onpointerdown = point;
	chart.onpointerleave = chart.onblur = () => show(last, false);
	chart.onkeydown = (event) => {
		const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
		if (!step) return;
		event.preventDefault();
		show(Math.min(Math.max(pointed + step, 0), last), true);
	};
	show(last, false);
}

/** The days from the first that has any to the last that counts, with those that nobody sent anything of. */
function fillDays() {
	const known = new Map(usage.days.map((day) => [day.day, day]));
	const days = [];
	const end = Date.parse(usage.to);
	for (let time = Date.parse(usage.days[0]!.day); time <= end; time += 24 * 60 * 60_000) {
		const day = new Date(time).toISOString().slice(0, 10);
		days.push(known.get(day) ?? { day, people: 0 });
	}
	return days;
}

function describeDays(days: Summary['days']) {
	const [first, last] = [days[0]!, days.at(-1)!];
	const most = Math.max(...days.map(({ people }) => people));
	return `People a day: ${write(first.people)} on ${writeDay(first.day)}, ${write(last.people)} on ${writeDay(last.day)}, and ${write(most)} at the most. The table has every day.`;
}

/** A round even number, not below this one. */
function getRound(number: number) {
	const size = 10 ** Math.floor(Math.log10(Math.max(number, 1)));
	return Math.max([1, 2, 4, 6, 8, 10].map((step) => step * size).find((round) => round >= number)!, 2);
}

//==============================================================================

function write(number: number) {
	return number.toLocaleString('en-US', { maximumFractionDigits: number < 10 ? 1 : 0 });
}

function writeShare(people: number, all = usage.people) {
	return writePart(people / all);
}

function writePart(share: number) {
	// Nearly all of them aren't all.
	const told = share > 0.99 ? Math.floor(share * 1000) / 1000 : share;
	return told.toLocaleString('en-US', { style: 'percent', maximumFractionDigits: share < 0.1 || share > 0.99 ? 1 : 0 });
}

function writeMinutes(minutes: number) {
	if (minutes < 1) return `${Math.round(minutes * 60)} s`;
	const whole = Math.round(minutes);
	return whole < 60 ? `${whole} min` : `${Math.floor(whole / 60)} h ${whole % 60} min`;
}

function writeDay(day: string, year?: 'numeric') {
	return new Date(day).toLocaleDateString('en-US', { day: 'numeric', month: 'short', timeZone: 'UTC', ...(year && { year }) });
}

function make<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, attributes: Record<string, string> = {}, ...inside: (Node | string)[]) {
	const element = document.createElement(tag);
	set(element, attributes);
	element.append(...inside);
	return element;
}

function makeShape(tag: string, attributes: Record<string, string | number>, text = '') {
	const shape = document.createElementNS('http://www.w3.org/2000/svg', tag);
	set(shape, attributes);
	shape.textContent = text;
	return shape;
}

function set(element: Element, attributes: Record<string, string | number>) {
	for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
}
