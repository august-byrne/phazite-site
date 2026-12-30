// SPDX-License-Identifier: AGPL-3.0-or-later
// The names of Phazite's commands on the usage page, as `npm run build` read them from its repository.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const names = JSON.parse(readFileSync(new URL('../../src/generated/commands.json', import.meta.url), 'utf8'));

test('each command has the name that Phazite shows', () => {
	const known = {
		'edit.undo': 'Undo',
		'edit.delete': 'Delete',
		'transport.playStop': 'Play / Stop',
		'app.quit': 'Quit Phazite',
		// Those of which each belongs to a style, a keymap or a mode.
		'section.outline.rnb': 'Apply Outline: R&B',
		'options.keymap.phazite': 'Keymap: Phazite',
		'options.keymap.abletonlive': 'Keymap: Ableton Live',
		'options.keymap.flstudio': 'Keymap: FL Studio',
		'options.theme.dark': 'Mode: Dark',
		'options.theme.highcontrast': 'Mode: High Contrast',
		'options.theme.followsystem': 'Mode: Follow System',
		// Without a name in the texts, by its ID.
		'view.toggleLeftPanel': 'Toggle Left Panel',
	};
	assert.deepEqual(Object.fromEntries(Object.keys(known).map((id) => [id, names[id]])), known);
	assert.ok(Object.keys(names).length > 300);
	for (const [id, name] of Object.entries(names)) {
		assert.match(id, /^[a-z][A-Za-z]*(\.[A-Za-z][A-Za-z0-9]*)+$/);
		assert.match(name, /^[A-Z][^{}|]*$/, id);
	}
});
