// SPDX-License-Identifier: AGPL-3.0-or-later
// What a listener has deleted or cancelled on a listening page (ListeningPage.astro), to have back.

import { clone, find, setText, type Shown } from './page';

export interface Offer {
	/** What happened to it. */
	readonly text: string;
	/** What the button says, if not "Undo". */
	readonly action?: string;
	haveBack: () => void;
	/** Has it offered no more. */
	putAway: () => void;
}

export function makeOffer<T extends Offer>(offer: T): Shown<T> {
	const element = clone('#offer');
	const action = find('.link', element);
	action.addEventListener('click', () => offer.haveBack());
	find('.close', element).addEventListener('click', () => offer.putAway());
	return {
		element,
		show(now) {
			offer = now;
			setText(find('span', element), offer.text);
			setText(action, offer.action ?? 'Undo');
		},
	};
}
