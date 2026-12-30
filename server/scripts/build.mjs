// SPDX-License-Identifier: AGPL-3.0-or-later
// Makes the pages the server shows (pages/) into dist/. They have their parts in common with Phazite's website, so this
// needs the packages of the repository this folder is in, which it installs if they aren't there, and Phazite's logo and
// icons and the names of its commands, from the Phazite repository beside this one or where PHAZITE_DIR says it is. Where
// neither is, as on Cloudflare's computers, it takes them from GitHub.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandFolders, readCommandNames } from './commands.mjs';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const parts = [
	['resources/logo/phazite.svg', 'src/generated/logo.svg'],
	['resources/icons/lucide', 'src/generated/lucide'],
];
const needed = [...parts.map(([from]) => from), ...commandFolders];

if (!existsSync(path.join(site, 'node_modules/astro'))) {
	// By its script, as npm is a program of another kind on Windows. npm says where that is.
	const npm = process.env.npm_execpath;
	if (!npm) throw new Error("The website's packages aren't there. Run this with `npm run build`, which installs them.");
	run(process.execPath, [npm, 'ci']);
}

const found = findPhazite();
const phazite = found ?? fetchPhazite();
for (const [from, to] of parts) {
	const target = path.join(site, to);
	rmSync(target, { recursive: true, force: true });
	mkdirSync(path.dirname(target), { recursive: true });
	cpSync(path.join(phazite, from), target, { recursive: true });
}
writeFileSync(path.join(site, 'src/generated/commands.json'), JSON.stringify(readCommandNames(phazite)));
if (!found) rmSync(phazite, { recursive: true, force: true });

run(process.execPath, ['scripts/astro.mjs', 'build', '--config', 'server/astro.config.mjs']);

function findPhazite() {
	const folder = path.resolve(site, process.env.PHAZITE_DIR ?? '../Phazite');
	if (needed.every((from) => existsSync(path.join(folder, from)))) return folder;
	if (process.env.PHAZITE_DIR) throw new Error(`PHAZITE_DIR, ${folder}, isn't the Phazite repository's folder.`);
	return undefined;
}

function fetchPhazite() {
	const folder = mkdtempSync(path.join(tmpdir(), 'phazite-'));
	const from = 'https://github.com/august-byrne/Phazite';
	run('git', ['clone', '--quiet', '--depth', '1', '--filter', 'blob:none', '--sparse', from, folder]);
	run('git', ['-C', folder, 'sparse-checkout', 'set', 'resources/logo', 'resources/icons/lucide', ...commandFolders]);
	return folder;
}

function run(program, options) {
	const { status, error } = spawnSync(program, options, { cwd: site, stdio: 'inherit' });
	if (error) throw error;
	if (status !== 0) process.exit(status ?? 1);
}
