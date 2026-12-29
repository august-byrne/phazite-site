// SPDX-License-Identifier: AGPL-3.0-or-later
// How the server's pages are made (pages/), from the parts they share with Phazite's website, by scripts/build.mjs. It
// runs in the repository's folder, which these paths start from.

import { defineConfig } from 'astro/config';

export default defineConfig({
	srcDir: './server',
	publicDir: './server/public',
	outDir: './server/dist',
	cacheDir: './server/node_modules/.astro',
	devToolbar: { enabled: false },
	// Everything in files of its own, as the pages let nothing else run or draw on them (src/answers.ts).
	build: { format: 'file', assets: 'a', inlineStylesheets: 'never' },
	vite: { build: { assetsInlineLimit: 0 } },
});
