// SPDX-License-Identifier: AGPL-3.0-or-later
// Hears from the sharing server that something changed on a link, its notes or its mixes, moments after it did
// (server/src/live.ts). Where that isn't to be had, whoever wants to know asks now and then, as without this.

/** How long the server may say nothing before the connection is taken for broken: it says something every 25 seconds. */
const longestSilence = 60_000;

/** What the server says of a link: how often it has changed, or, without that, that it won't tell. */
interface Told {
	id: string;
	changes?: number;
}

export class LiveChanges {
	/** Called with how often the link has changed, each time the server says so: also where that is nothing new. */
	onHeard = (_changes: number) => {};
	/** Whether the server tells of each change for now. */
	isOn = false;

	private stream: EventSource | undefined;
	private silence: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly id: string) {}

	/** Listens, unless it does already. Where the connection breaks, the browser makes it anew by itself. */
	open() {
		if (this.stream) return;
		const stream = new EventSource(`/api/v1/live?links=${this.id}`);
		stream.onmessage = ({ data }: MessageEvent<string>) => this.hear(JSON.parse(data) as Told);
		stream.onerror = () => (this.isOn = false);
		this.stream = stream;
		this.waitForNext();
	}

	close() {
		clearTimeout(this.silence);
		this.stream?.close();
		this.stream = undefined;
		this.isOn = false;
	}

	private hear({ changes }: Told) {
		this.waitForNext();
		this.isOn = changes !== undefined;
		if (changes !== undefined) this.onHeard(changes);
	}

	/** Has the connection be made anew once the server has said nothing for too long, as where it refused it. */
	private waitForNext() {
		clearTimeout(this.silence);
		this.silence = setTimeout(() => {
			this.close();
			this.open();
		}, longestSilence);
	}
}
