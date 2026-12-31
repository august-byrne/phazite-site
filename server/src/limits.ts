// SPDX-License-Identifier: AGPL-3.0-or-later
// How much the server takes, all in one place. How long a mix lasts and how much all songs together may take are
// settings, in wrangler.jsonc.

const megabyte = 1_000_000;

export const limits = {
	/** What is said of one mix of a song, in bytes of JSON. */
	songBytes: 512 * 1024,
	/** A song's sound. Cloudflare takes 100 MB in one request: this is about 49 minutes at 256 kbit/s. */
	soundBytes: 95 * megabyte,
	/** More than Opus ever needs for a second. */
	soundBytesPerSecond: 75_000,
	/** The stems that come with a mix. All of them are in one file, which is no larger than a song's. */
	stems: 32,
	seconds: 3 * 60 * 60,
	title: 200,
	name: 100,
	bars: 10_000,
	sections: 1000,
	slicesPerBar: 64,
	waveformBytes: 250_000,

	/** Links in all. Each has a database, for what is said of the mixes that are heard, of one more on its way, and the
	notes. Together that is less than the 5 GB that all databases have on Cloudflare's free plan: once those are full,
	nobody can write a note. */
	links: 2200,
	mixBytes: 1024 * 1024,
	notesBytes: 600_000,
	/** Links that one person has at the same time, which is one key as long as there are no accounts. */
	linksPerOwner: 25,
	/** Mixes that are heard on one link. One more takes the oldest away. */
	mixesPerLink: 5,
	/** What comes from one network in a day, whatever keys it uses. */
	mixesPerDay: 60,
	bytesPerDay: 500 * megabyte,
	reportsPerDay: 5,

	notesPerLink: 500,
	notesPerWriter: 200,
	/** All of a link's, to whichever notes. The song's owner may write to every note. */
	repliesPerLink: 1000,
	repliesPerWriter: 500,
	/** A note or a reply, in bytes of JSON and in letters, and the name with it. */
	noteBytes: 16 * 1024,
	noteText: 2000,
	noteName: 60,

	/** How many listen to a link at the same time (live.ts), and to how many links one does. */
	listenersPerLink: 200,
	linksPerListener: 10,

	/** A letter takes up to nine in a form. */
	reportBytes: 64 * 1024,
	reportText: 4000,
	reportFrom: 300,
	reportsPerLink: 20,
	reports: 5000,
	reportDays: 90,

	/** What a copy of Phazite counted in a day (usage.ts), in bytes of JSON, and what of it: how many parts of the window,
	how many commands, and how often it says one was used at the most. */
	usageBytes: 32 * 1024,
	usageParts: 30,
	usageCommands: 500,
	usageTimes: 100_000,
	/** How long ago a day may be that is sent now. */
	usageDays: 10,
	/** What one network sends in a day. */
	usagePerDay: 10,
	/** How many commands that this server doesn't know have room in a day's totals, and how many versions. */
	usageNames: 100,
	usageVersions: 50,
	/** How many networks must have sent something in one day before everyone sees new totals. */
	usageTogether: 10,
	/** How far back the page goes that shows them, and what it adds up. */
	usageDaysShown: 90,
	usageDaysAdded: 30,

	/** A crash report (crashes.ts), in bytes and in letters. */
	crashBytes: 12 * 1024,
	crashText: 4000,
	crashes: 5000,
	crashesPerDay: 10,
	crashDays: 180,
	/** How many places the page has room for. */
	crashGroups: 200,
	/** A password that nobody finds by trying has at least so many letters. */
	shortestOwnerKey: 20,
} as const;
