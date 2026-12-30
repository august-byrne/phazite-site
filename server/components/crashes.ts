// SPDX-License-Identifier: AGPL-3.0-or-later
// Shows the crash reports (CrashReports, src/shown.ts), which it asks the server for: the browser sends the password with
// that too. A report is text from somebody's computer, so it is only ever put in as text.

import type { CrashGroup, CrashReports } from '../src/shown.ts';

const days = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const place = document.getElementById('crashes')!;

try {
	const answer = await fetch('/api/v1/crashes');
	if (!answer.ok) throw new Error(answer.statusText);
	place.append(...showAll(await answer.json()));
} catch {
	place.append(make('p', 'The reports couldn’t be read. Wait a minute, then load the page again.'));
}

function showAll({ groups, places }: CrashReports) {
	if (groups.length === 0) return [make('p', 'None have come.')];
	const missing = places - groups.length;
	const more = missing === 1 ? '1 older place isn’t shown.' : `${missing} older places aren’t shown.`;
	return [...groups.map(show), ...(missing > 0 ? [make('p', more)] : [])];
}

function show({ version, place, count, first, last, texts }: CrashGroup) {
	const group = document.createElement('details');
	const summary = make('summary');
	const head = make('div');
	head.append(make('strong', place), make('span', count === 1 ? '1 report' : `${count} reports`));
	head.append(make('small', `${days.formatRange(first, last)} · ${version}`));
	summary.append(head);
	group.append(summary);
	for (const text of texts) {
		const button = make('button', 'Copy');
		button.addEventListener('click', async () => {
			await navigator.clipboard.writeText(text);
			button.textContent = 'Copied';
		});
		group.append(make('pre', text), button);
	}
	return group;
}

function make(tag: string, text = '') {
	const element = document.createElement(tag);
	element.textContent = text;
	return element;
}
