// SPDX-License-Identifier: AGPL-3.0-or-later
// What every answer of the server says besides itself: that it is nobody else's to keep, to frame or to guess at.

const always = {
	'X-Content-Type-Options': 'nosniff',
	'X-Robots-Tag': 'noindex, nofollow',
	'Referrer-Policy': 'no-referrer',
	'Strict-Transport-Security': 'max-age=31536000',
	'Cross-Origin-Resource-Policy': 'same-origin',
	'X-Frame-Options': 'DENY',
};

/** An answer for a program. */
export function answerJSON(value: unknown, status = 200, headers: Record<string, string> = {}) {
	return answerText(value === undefined ? null : JSON.stringify(value), status, headers);
}

/** The same for what is written out as JSON already. */
export function answerText(text: string | null, status = 200, headers: Record<string, string> = {}) {
	return answer(text, status, {
		...(text !== null && { 'Content-Type': 'application/json; charset=utf-8' }),
		'Cache-Control': 'no-store',
		'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
		...headers,
	});
}

/** Events for a program, each as it comes: nothing on the way may hold them back to make them smaller. */
export function answerEvents(events: ReadableStream | null) {
	return answer(events, 200, {
		'Content-Type': 'text/event-stream',
		'Cache-Control': 'no-store, no-transform',
		'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
	});
}

/** A page, whose own scripts and styles are those from the server and those with this nonce. */
export function answerPage(body: BodyInit | null, nonce: string, status = 200, headers: Record<string, string> = {}) {
	return answer(body, status, {
		'Content-Type': 'text/html; charset=utf-8',
		'Cache-Control': 'private, no-cache',
		'Content-Security-Policy': [
			"default-src 'none'",
			`script-src 'self' 'nonce-${nonce}'`,
			`style-src 'self' 'nonce-${nonce}'`,
			"font-src 'self'",
			"img-src 'self' data:",
			"media-src 'self' blob:",
			"connect-src 'self'",
			"form-action 'self'",
			"base-uri 'none'",
			"frame-ancestors 'none'",
		].join('; '),
		'Cross-Origin-Opener-Policy': 'same-origin',
		'Permissions-Policy': 'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
		...headers,
	});
}

export function answer(body: BodyInit | null, status: number, headers: Record<string, string>) {
	return new Response(body, { status, headers: { ...always, ...headers } });
}
