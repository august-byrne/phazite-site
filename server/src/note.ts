// SPDX-License-Identifier: AGPL-3.0-or-later
// A listener's note, as the listening page sends it (src/listen/shared-notes.ts), and a report of a song.

import { type Fields, toNumber, toText, toWhole } from './check.ts';
import { limits } from './limits.ts';

export interface SentNote {
	/** The number of the mix it is about. Without one it is about the newest. */
	mix?: number;
	/** The moment it is about, in seconds from the mix's start. */
	at: number;
	text: string;
	/** Who wrote it, if they said. */
	name: string;
}

export interface Report {
	reason: string;
	text: string;
	/** Who sent it and how to answer them, if they said. */
	from: string;
}

export function readNote({ mix, at, text, name }: Fields): SentNote {
	return {
		...(mix !== undefined && { mix: toWhole(mix, 'mix', 1, Number.MAX_SAFE_INTEGER) }),
		at: toNumber(at, 'at', 0, limits.seconds),
		text: toText(text, 'text', limits.noteText, { lines: true }),
		name: toText(name ?? '', 'name', limits.noteName, { isNeeded: false }),
	};
}

export function readReport({ reason, text, from }: Fields): Report {
	return {
		reason: toText(reason ?? '', 'reason', 40, { isNeeded: false }),
		text: toText(text, 'text', limits.reportText, { lines: true }),
		from: toText(from ?? '', 'from', limits.reportFrom, { isNeeded: false }),
	};
}
