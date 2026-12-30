// SPDX-License-Identifier: AGPL-3.0-or-later
// What networks did today, each under a name that says of none which it is. The databases that count by networks each have
// these two tables for it: "today", with the day and its salt, and "networks".

/** Forgets what networks did before today, if that is still to do, which is once a day. Says how many there were then. The
job of an hour that is over, when it runs late, takes no day back. */
export function beginDay(sql: SqlStorage, now: number) {
	const day = new Date(now).toISOString().slice(0, 10);
	if (sql.exec('SELECT 1 FROM today WHERE day >= ?', day).toArray().length > 0) return undefined;
	const { networks } = sql.exec<{ networks: number }>('SELECT count(*) AS networks FROM networks').one();
	sql.exec('DELETE FROM networks');
	sql.exec('DELETE FROM today');
	sql.exec('INSERT INTO today VALUES (?, ?)', day, crypto.randomUUID());
	return networks;
}

/** What stands for a network until the day is over. Thousands of addresses have the same name, as Cloudflare could bring
back yesterday's salt, and with it anybody could try them all. That two of a day's networks have one is rare, and does no
harm: they count together. */
export async function nameNetwork(sql: SqlStorage, address: string) {
	const { salt } = sql.exec<{ salt: string }>('SELECT salt FROM today').one();
	const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt} ${address}`));
	return new Uint8Array(hash).toHex().slice(0, 5);
}
