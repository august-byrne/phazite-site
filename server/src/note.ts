// SPDX-License-Identifier: AGPL-3.0-or-later
// A listener's note, as the listening page sends it (src/listen/shared-notes.ts), and a report of a song.

import { type Fields, toNumber, toText } from './check.ts';
import { limits } from './limits.ts';

export type SentNote = {
	/** The moment it is about, in seconds from the song's start. */
	at: number;
	text: string;
	/** Who wrote it, if they said. */
	name: string;
};

export interface Report {
	reason: string;
	text: string;
	/** Who sent it and how to answer them, if they said. */
	from: string;
}

export function readNote({ at, text, name }: Fields): SentNote {
	return {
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
