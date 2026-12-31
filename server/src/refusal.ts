// SPDX-License-Identifier: AGPL-3.0-or-later
// Why the server doesn't do what it was asked, by a word that programs go by, and the status that goes with it.

export const statuses = {
	bad_request: 400,
	no_key: 401,
	not_owner: 401,
	not_yours: 403,
	not_found: 404,
	not_allowed: 405,
	/** There are as many as there may be, of links that one key has or of notes or replies on one. */
	too_many: 409,
	/** The note that a reply is to isn't there anymore, though its link is. */
	note_gone: 410,
	no_length: 411,
	too_big: 413,
	not_the_sound: 422,
	not_opus: 422,
	/** One network asked too often in a minute, or sent too much in a day. */
	too_often: 429,
	too_much_today: 429,
	uploads_off: 503,
	/** The page for whoever runs the server has no password yet. */
	no_password: 503,
	try_again: 503,
	full: 507,
} as const;

export type Reason = keyof typeof statuses;

export class Refusal extends Error {
	readonly reason: Reason;

	/** The message is for whoever writes a program that asks: a listener or a user of Phazite never sees it. */
	constructor(reason: Reason, message: string) {
		super(message);
		this.reason = reason;
	}

	get status() {
		return statuses[this.reason];
	}
}
