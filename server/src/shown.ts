// SPDX-License-Identifier: AGPL-3.0-or-later
// What the pages about Phazite itself show, as the server writes it into them: how it is used, and where it stopped.

/** The parts of Phazite's window by the names it sends (src/services/UsageNumbers.h in its repository), and what the page
calls them. */
export const parts: Record<string, string> = {
	playlist: 'Playlist',
	pianoRoll: 'Piano roll',
	audioClipEditor: 'Audio clip editor',
	mixer: 'Mixer',
	devices: 'Devices',
	pluginWindows: 'Plug-in windows',
	browser: 'Browser',
	inspector: 'Inspector',
	project: 'Project view',
	versions: 'Versions',
	assistant: 'Assistant',
	topBar: 'Top bar and menus',
	windows: 'Settings and other windows',
};

/** What everyone's usage numbers come to, as they were added up last. Someone who used Phazite on three days counts three
times in `people`, as nothing says that these were one person. */
export interface Summary {
	/** Each of the 90 days until `to` that has any, the oldest first. What comes of the days after it hasn't come yet, for
	the most part. */
	days: { day: string; people: number }[];
	/** The first of the 30 days until `to`. The rest is what came of the days since then, those after `to` too. */
	from: string;
	to: string;
	people: number;
	crashed: number;
	versions: { version: string; people: number; crashed: number }[];
	systems: { system: string; people: number }[];
	parts: { part: string; people: number; minutes: number }[];
	commands: { command: string; people: number; times: number }[];
}

/** The crash reports, for whoever runs the server. */
export interface CrashReports {
	/** Those that stopped at the same place together, what came last first. */
	groups: CrashGroup[];
	/** How many such places there are in all. */
	places: number;
}

/** The crash reports of one version that stopped at the same place. */
export interface CrashGroup {
	version: string;
	place: string;
	count: number;
	/** The days on which the first and the last of them came, in UTC: where each begins, in milliseconds since 1970. */
	first: number;
	last: number;
	/** The newest three of them, word for word. */
	texts: string[];
}
