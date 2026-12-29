// SPDX-License-Identifier: AGPL-3.0-or-later
// Reads what was sent: each part is what it has to be, or the request is refused.

import { Refusal } from './refusal.ts';

export type Fields = Record<string, unknown>;

/** Reads a body as text, but no more of it than this. */
export async function readText(request: Request, most: number) {
	const parts: Uint8Array[] = [];
	let size = 0;
	for await (const part of request.body ?? []) {
		size += part.length;
		if (size > most) throw new Refusal('too_big', `The body has more than ${most} bytes.`);
		parts.push(part);
	}
	const bytes = new Uint8Array(size);
	let at = 0;
	for (const part of parts) {
		bytes.set(part, at);
		at += part.length;
	}
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		throw new Refusal('bad_request', 'The body is not UTF-8.');
	}
}

export async function readFields(request: Request, most: number) {
	const text = await readText(request, most);
	try {
		return toFields(JSON.parse(text), 'The body');
	} catch (error) {
		if (error instanceof Refusal) throw error;
		throw new Refusal('bad_request', 'The body is not JSON.');
	}
}

export function toFields(value: unknown, what: string): Fields {
	if (typeof value !== 'object' || value === null || Array.isArray(value))
		throw new Refusal('bad_request', `${what} is not an object.`);
	return value as Fields;
}

/** A list of what `read` makes of each value in it. */
export function toList<T>(value: unknown, what: string, most: number, read: (item: unknown, what: string) => T) {
	if (!Array.isArray(value)) throw new Refusal('bad_request', `${what} is not a list.`);
	if (value.length > most) throw new Refusal('too_big', `${what} has more than ${most} items.`);
	return value.map((item, index) => read(item, `${what}[${index}]`));
}

export function toNumber(value: unknown, what: string, least: number, most: number) {
	if (typeof value !== 'number' || !(value >= least && value <= most))
		throw new Refusal('bad_request', `${what} is not a number from ${least} to ${most}.`);
	return value;
}

export function toWhole(value: unknown, what: string, least: number, most: number) {
	const number = toNumber(value, what, least, most);
	if (!Number.isInteger(number)) throw new Refusal('bad_request', `${what} is not a whole number.`);
	return number;
}

/** What turns the letters after it around, so that a text reads as another one. */
const turns = /[\u202a-\u202e\u2066-\u2069]/g;
/** What shows nothing by itself: spaces, accents without their letter, and what is there only for its neighbours. */
const blank = /[\s\p{Default_Ignorable_Code_Point}\p{Mark}\u2800]/gu;

/** One line of text, or, for `lines`, several, without the space around it, and with something in it that shows. */
export function toText(value: unknown, what: string, most: number, { lines = false, isNeeded = true } = {}) {
	if (typeof value !== 'string') throw new Refusal('bad_request', `${what} is not text.`);
	const controls = lines ? /[\0-\x08\x0b-\x1f\x7f-\x9f]/g : /[\0-\x1f\x7f-\x9f\u2028\u2029]/g;
	const text = value
		.toWellFormed()
		.replace(/\r\n?/g, '\n')
		.replace(controls, lines ? '' : ' ')
		.replace(turns, '')
		.trim();
	if (text.length > most) throw new Refusal('too_big', `${what} has more than ${most} letters.`);
	const isEmpty = !text.replace(blank, '');
	if (isNeeded && isEmpty) throw new Refusal('bad_request', `${what} is empty.`);
	return isEmpty ? '' : text;
}
