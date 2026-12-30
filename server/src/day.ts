// SPDX-License-Identifier: AGPL-3.0-or-later
// What one copy of Phazite counted in a day, as it sends it, read and checked.

import { type Fields, toFields, toText, toWhole } from './check.ts';
import { limits } from './limits.ts';
import { Refusal } from './refusal.ts';
import { parts } from './shown.ts';

/** What Phazite can say it runs on. */
const systems = ['Windows 11', 'Windows 10', 'Linux', 'macOS'];

/** What one copy of Phazite counted in a day. */
export interface UsageRecord {
	/** As its user's calendar has it. */
	day: string;
	version: string;
	system: string;
	crashed: boolean;
	/** How long each part of the window was used. */
	minutes: Record<string, number>;
	/** How often each command was used, by its ID. */
	commands: Record<string, number>;
}

/** A day as a text, 2026-12-30, in UTC. */
export const writeDay = (time: number) => new Date(time).toISOString().slice(0, 10);

export function readUsage(fields: Fields, now: number): UsageRecord {
	const { day, version, system, crashed, minutes, commands } = fields;
	if (typeof crashed !== 'boolean') throw new Refusal('bad_request', 'crashed is neither true nor false.');
	const used = readCounts(minutes, 'minutes', limits.usageParts, 24 * 60, (name) => Object.hasOwn(parts, name));
	// Each is rounded by itself, so they may come to a little more.
	if (sum(Object.values(used)) > 24 * 60 + limits.usageParts)
		throw new Refusal('bad_request', 'minutes has more of them than a day.');
	return {
		day: readDay(day, now),
		version: readVersion(version),
		system: systems.find((name) => name === toText(system, 'system', 40)) ?? 'Other',
		crashed,
		minutes: used,
		commands: readCounts(commands, 'commands', limits.usageCommands, limits.usageTimes, isCommand),
	};
}

/** A day that is over somewhere, and not too long ago. */
function readDay(value: unknown, now: number) {
	const day = toText(value, 'day', 10);
	const time = /^\d{4}-\d\d-\d\d$/.test(day) ? Date.parse(day) : Number.NaN;
	// Where the calendar is ahead the most, a day is over 14 hours before it is in UTC. Where it is behind the most, the
	// last one on which it may come is over 12 hours after.
	const hour = 60 * 60_000;
	const isIt = time <= now - 10 * hour && time >= now - ((limits.usageDays + 1) * 24 + 12) * hour;
	if (!isIt || writeDay(time) !== day) throw new Refusal('bad_request', 'day is not one of the last days.');
	return day;
}

function readVersion(value: unknown) {
	const version = toText(value, 'version', 40);
	if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)) throw new Refusal('bad_request', 'version is not one of Phazite.');
	return version;
}

/** The letters and the dot that every command's ID has, such as "edit.undo". None of an object's own names is like that. */
const isCommand = (name: string) => name.length <= 64 && /^[a-z][A-Za-z]*(\.[A-Za-z][A-Za-z0-9]*)+$/.test(name);

/** Whole numbers by names, without those that are 0. What this server doesn't know, a newer Phazite's perhaps, is left
out. */
function readCounts(value: unknown, what: string, mostNames: number, most: number, isKnown: (name: string) => boolean) {
	const entries = Object.entries(toFields(value, what));
	if (entries.length > mostNames) throw new Refusal('too_big', `${what} has more than ${mostNames} names.`);
	const counts = entries.map(([name, count]) => [name, toWhole(count, `${what}.${name.slice(0, 64)}`, 0, most)] as const);
	return Object.fromEntries(counts.filter(([name, count]) => count > 0 && isKnown(name)));
}

const sum = (numbers: number[]) => numbers.reduce((all, number) => all + number, 0);
