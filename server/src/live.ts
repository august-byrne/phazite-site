// SPDX-License-Identifier: AGPL-3.0-or-later
// Tells whoever listens to links of each change of what those give them, moments after it, in a stream of events as
// browsers read them (EventSource). A program then asks for the notes, as it would without this. Listening costs nothing
// while nothing changes: the stream only waits, and each link's object sleeps, as Cloudflare keeps its sockets meanwhile
// (Link.fetch()).

/** How often it says again how it is, in milliseconds: whoever has heard nothing for a minute knows that the stream is
broken. */
const beat = 25_000;

/** How soon a browser asks again after the stream's end, in milliseconds. */
const pause = 2000;

/** The header in which a link says how often it has changed until now. */
export const changesHeader = 'X-Changes';

/** A link that is listened to. */
interface Listened {
	id: string;
	/** How often it has changed: the number that its notes' tag begins with. Without one, it isn't there, or too many listen
	to it already, or it failed. */
	changes: number | undefined;
	/** Through this it says so again with each change. */
	socket: WebSocket | null;
	error?: unknown;
}

/** Tells of these links for so many milliseconds, or until whoever listens is gone. */
export async function tellOfChanges(
	links: DurableObjectNamespace,
	ids: readonly string[],
	{ time, gone }: { time: number; gone: AbortSignal }
) {
	const all = await Promise.all(ids.map((id) => listenTo(links, id)));
	const failed = all.filter(({ error }) => error !== undefined);
	if (failed.length === all.length) throw failed[0]?.error;
	// One that fails keeps nobody from the others.
	for (const { error } of failed) console.error(error);
	const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
	const writer = writable.getWriter();
	const coder = new TextEncoder();
	const write = (text: string) => void writer.write(coder.encode(text)).catch(stop);
	const tell = ({ id, changes }: Listened) => write(`data: ${JSON.stringify({ id, changes })}\n\n`);
	const timers = [setInterval(() => all.forEach(tell), beat), setTimeout(stop, time)];
	function stop() {
		timers.forEach((timer) => clearTimeout(timer));
		for (const { socket } of all) socket?.close();
		writer.close().catch(() => {});
	}

	for (const link of all) {
		link.socket?.addEventListener('message', ({ data }) => {
			link.changes = Number(data);
			tell(link);
		});
		// A new version of the server goes online, say. Whoever listens asks again.
		link.socket?.addEventListener('close', stop);
		link.socket?.accept();
	}
	writer.closed.catch(stop);
	gone.addEventListener('abort', stop);
	write(`retry: ${pause}\n\n`);
	all.forEach(tell);
	return readable;
}

async function listenTo(links: DurableObjectNamespace, id: string): Promise<Listened> {
	try {
		const answer = await links.getByName(id).fetch('https://link/', { headers: { Upgrade: 'websocket' } });
		const { webSocket: socket, headers } = answer;
		return { id, changes: socket ? Number(headers.get(changesHeader)) : undefined, socket };
	} catch (error) {
		return { id, changes: undefined, socket: null, error };
	}
}
