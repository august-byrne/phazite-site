// SPDX-License-Identifier: AGPL-3.0-or-later
// Reads the names of Phazite's commands from its repository, for the page that shows how often each is used: Phazite sends
// their IDs.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const texts = 'resources/strings/en';
const lists = 'tests/golden/commands';
/** The folders it reads. */
export const commandFolders = [texts, lists];
/** Those that neither of the two names: Phazite puts the names of the first three together itself, and the others have IDs
that aren't written as in the texts. */
const others = {
	'options.keymap.phazite': 'Keymap: Phazite',
	'options.keymap.abletonlive': 'Keymap: Ableton Live',
	'options.keymap.flstudio': 'Keymap: FL Studio',
	'options.theme.highcontrast': 'Mode: High Contrast',
	'options.theme.followsystem': 'Mode: Follow System',
};

/** The name of each command by its ID, such as "edit.undo". */
export function readCommandNames(phazite) {
	const names = { ...others };
	for (const file of readdirSync(path.join(phazite, texts)).filter((file) => file.endsWith('.json')))
		findCommands(JSON.parse(readFileSync(path.join(phazite, texts, file), 'utf8')), names);
	// The first list has the names beside the IDs. Some commands have none there nor in the texts, such as the example songs'
	// and the panels': their IDs say what they are.
	for (const file of ['catalogue.txt', 'app-catalogue.txt'])
		for (const line of readFileSync(path.join(phazite, lists, file), 'utf8').split('\n')) {
			const [id, name] = line.split(' | ');
			if (!/^[a-z]\w*(\.\w+)+$/.test(id)) continue;
			if (file === 'catalogue.txt') names[id] = name;
			names[id] ??= writeWords(id);
		}
	return names;
}

/** The commands' texts are in a file's groups named "commands", each where its ID says. */
function findCommands(texts, names) {
	for (const [key, group] of Object.entries(texts)) {
		if (typeof group !== 'object') continue;
		if (key === 'commands') readCommands(group, [], names);
		else findCommands(group, names);
	}
}

function readCommands({ name, description, ...groups }, at, names) {
	// A name with a part of its own, {{song}}, is that of several commands.
	if (typeof name === 'string' && typeof description === 'string' && !name.includes('{{'))
		// "delete" can't be a name in C++, so the texts have it as "deleteCommand".
		names[at.join('.').replace(/Command$/, '')] = name;
	for (const [key, group] of Object.entries({ name, description, ...groups }))
		if (typeof group === 'object') readCommands(group, [...at, key], names);
}

/** "view.toggleLeftPanel" is "Toggle Left Panel". */
function writeWords(id) {
	const [, ...rest] = id.split('.');
	const words = rest.join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').split(' ');
	return words.map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');
}
