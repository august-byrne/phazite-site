// SPDX-License-Identifier: AGPL-3.0-or-later
// The switch between a song's mixes on a listening page (ListeningPage.astro), once it has several: one for each, the
// newest first. A press on one, or an arrow key, plays the song on in that, from the bar where it is.

import { clone, find, setChildren, setText } from './page';
import { formatDay, type Mix } from './song';

const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

export class MixSwitch {
	/** Called when another mix is chosen, by its number. */
	onPick = (_number: number) => {};

	/** What there is of each on the page, by its number. */
	private readonly choices = new Map<number, HTMLElement>();

	/** Shows these, and which of them plays. Those that weren't there the last time are marked as new until they are heard.
	Where one is left, its version is said as if it had always been alone. */
	show(mixes: readonly Mix[], playing: Mix) {
		const row = find('#mixes');
		const hadFocus = row.contains(document.activeElement);
		const isFirst = this.choices.size === 0;
		for (const mix of mixes) {
			if (this.choices.has(mix.number)) continue;
			const choice = this.make(mix);
			choice.classList.toggle('new', !isFirst);
			this.choices.set(mix.number, choice);
		}
		for (const mix of mixes) {
			const choice = this.choices.get(mix.number) as HTMLElement;
			const isPlaying = mix.number === playing.number;
			if (isPlaying) choice.classList.remove('new');
			find<HTMLInputElement>('input', choice).checked = isPlaying;
			setText(find('.date', choice), choice.matches('.new') ? 'New' : day.format(new Date(mix.version.date)));
		}
		setChildren(row, mixes.map(({ number }) => this.choices.get(number) as HTMLElement));
		setText(find('.version'), `${playing.version.name} · ${formatDay(playing.version.date)}`);
		find('main').classList.toggle('several', mixes.length > 1);
		// The one that had the keyboard may be gone, or all of them.
		if (hadFocus) (mixes.length > 1 ? find(':checked', row) : find('#play')).focus({ preventScroll: true });
		bringIntoRow(this.choices.get(playing.number) as HTMLElement, row);
	}

	private make({ number, version }: Mix) {
		const choice = clone('#mix');
		find('.name', choice).textContent = version.name;
		find('input', choice).addEventListener('change', () => this.onPick(number));
		return choice;
	}
}

/** Scrolls a row, and not the page, to where one of its choices shows, or, where it is longer than that, its beginning. */
function bringIntoRow(choice: HTMLElement, row: HTMLElement) {
	const [at, room] = [choice, row].map((element) => element.getBoundingClientRect()) as [DOMRect, DOMRect];
	row.scrollLeft += Math.min(at.left - room.left, Math.max(at.right - room.right, 0));
}
