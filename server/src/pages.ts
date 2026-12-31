// SPDX-License-Identifier: AGPL-3.0-or-later
// The pages people see: a link's song, to hear and to leave notes on, a form to report it, and what is there where a
// link has ended. `npm run build` makes them (pages/), and here a song is written into its page as it is sent.

import { formatDay } from '../../src/listen/song.ts';
import { answerPage } from './answers.ts';
import type { ShownSong } from './link.ts';
import type { Reason } from './refusal.ts';

type Page = 'song' | 'report' | 'reported' | 'gone' | 'trouble' | 'usage' | 'crashes';

/** What a page says of why something can't be done, where that isn't the server's fault. */
const words: Partial<Record<Reason, string>> = {
	too_often: 'Too many requests came from your network. Wait a minute, then try again.',
	too_many: 'This song has many reports already, so yours wasn’t added.',
	too_much_today: 'Too many reports came from your network today. Try again tomorrow.',
	full: 'We can’t take more reports for now. Try again in a few days.',
	bad_request: 'Your report has no text. Go back and write what is wrong.',
	too_big: 'Your report is too long. Go back and shorten it.',
	not_owner: 'This page is only for whoever runs this server.',
	no_password:
		'This page opens with a password of at least 20 letters, and none is set. Whoever runs this server sets it at Cloudflare, as the secret OWNER_KEY.',
};

/** A link's song as JSON, as the listening page's scripts read it (Song, src/listen/song.ts). */
export function writeSong(id: string, { title, ends, newest, others }: ShownSong) {
	const facts = JSON.stringify({ id, address: `/api/v1/links/${id}`, ends, title });
	const written = [newest, ...others].map(({ rest, stems: tracks, ...mix }) => {
		const sound = getSoundAddress(id, mix.number);
		const stems = tracks && { tracks, sound: getStemsAddress(id, mix.number) };
		const facts = JSON.stringify({ ...mix, sound, stems });
		return `${facts.slice(0, -1)},${rest.slice(1)}`;
	});
	return `${facts.slice(0, -1)},"mixes":[${written.join(',')}]}`;
}

const getSoundAddress = (id: string, mix: number) => `/s/${id}/${mix}.m4a`;
const getStemsAddress = (id: string, mix: number) => `/s/${id}/${mix}-stems.m4a`;

/** The listening page (src/listen/ListeningPage.astro) with a link's song. */
export async function showSong(env: Env, id: string, song: ShownSong) {
	const { title, ends, newest, others } = song;
	const { number, version } = newest;
	const data = writeSong(id, song);
	return fill(env, 'song', 200, (page) =>
		(others.length > 0 ? page.on('main', set({ class: 'several' })) : page)
			.on('title', write(`${title} | Phazite`))
			.on('meta[name="description"], meta[property="og:description"]', set({ content: `Hear ${title} and leave notes.` }))
			.on('meta[property="og:title"]', set({ content: title }))
			.on('#song', write(title))
			.on('.version', write(`${version.name} · ${formatDay(version.date)}`))
			.on('#ends', write(formatDay(ends)))
			.on('#report', set({ href: `/s/${id}/report` }))
			.on('audio', set({ src: getSoundAddress(id, number) }))
			.on('#data', writeData(data))
	);
}

/** The page with everyone's usage numbers, whose script draws them from this JSON. With `when`, which says which ones they
are, it has those that only whoever runs the server sees, and no browser keeps it. */
export async function showUsage(env: Env, data: string, when?: string) {
	const prepare = (page: HTMLRewriter) => (when ? page.on('#when', write(when)) : page).on('#data', writeData(data));
	return fill(env, 'usage', 200, prepare, when ? { 'Cache-Control': 'no-store' } : {});
}

export async function showReportForm(env: Env, id: string, title: string) {
	return fill(env, 'report', 200, (page) =>
		page
			.on('#song', write(title))
			.on('form', set({ action: `/s/${id}/report` }))
			.on('#back', set({ href: `/s/${id}` }))
	);
}

export async function showPage(env: Env, name: Page, status: number) {
	return fill(env, name, status, (page) => page);
}

/** Says to whoever sees it why something can't be done. */
export async function showTrouble(env: Env, reason: Reason, status: number, headers: Record<string, string>) {
	const why = words[reason];
	return fill(env, 'trouble', status, (page) => (why ? page.on('#why', write(why)) : page), headers);
}

async function fill(
	env: Env,
	name: Page,
	status: number,
	prepare: (page: HTMLRewriter) => HTMLRewriter,
	headers: Record<string, string> = {}
) {
	const page = await env.PAGES.fetch(`https://pages/${name}.html`);
	if (!page.ok) throw new Error(`There is no page ${name}.`);
	const nonce = crypto.getRandomValues(new Uint8Array(16)).toBase64();
	// Only for what the page was built with: what is written into it here isn't gone through again.
	const rewriter = prepare(new HTMLRewriter()).on('script, style', set({ nonce }));
	return answerPage(rewriter.transform(page).body, nonce, status, headers);
}

function writeData(json: string) {
	// A script's text ends at the first "</script", whatever it is in.
	const text = json.replaceAll('<', '\\u003c');
	return { element: (place: Element) => void place.setInnerContent(text, { html: true }) };
}

function write(text: string) {
	return { element: (place: Element) => void place.setInnerContent(text) };
}

function set(attributes: Record<string, string>) {
	return {
		element(place: Element) {
			// Quotes it escapes by itself.
			for (const [name, value] of Object.entries(attributes)) place.setAttribute(name, value.replaceAll('&', '&amp;'));
		},
	};
}
