// SPDX-License-Identifier: AGPL-3.0-or-later
// The tables of a small database, which each version of the server brings up to date before it uses them.

/** What one version changed: in SQL, or in code where that needs to go through what is there. */
export type Step = string | ((sql: SqlStorage) => void);

/** Whether anything was ever kept there. */
export function hasTables({ sql }: DurableObjectStorage) {
	return sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'").toArray().length > 0;
}

/** Takes the steps that are new: the first ones make the tables, and later versions add theirs at the end. */
export function prepareTables(storage: DurableObjectStorage, steps: readonly Step[]) {
	storage.transactionSync(() => {
		const { sql } = storage;
		sql.exec('CREATE TABLE IF NOT EXISTS steps (taken INTEGER NOT NULL)');
		const taken = Number(sql.exec('SELECT taken FROM steps').toArray()[0]?.taken ?? 0);
		if (taken >= steps.length) return;
		for (const step of steps.slice(taken)) {
			if (typeof step === 'string') sql.exec(step);
			else step(sql);
		}
		sql.exec('DELETE FROM steps');
		sql.exec('INSERT INTO steps VALUES (?)', steps.length);
	});
}
