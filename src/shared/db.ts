import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { config } from './config.ts';
import { errorText, log } from './log.ts';

export const db = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
// Without these two listeners, a database restart would crash the process.
// The first is for connections that are resting, the second for connections in use (there the query fails too).
db.on('error', (error) => log(`database connection lost: ${errorText(error)}`));
db.on('connect', (client) => { client.on('error', () => {}); });

export type Tx = pg.PoolClient;

/** All queries inside `work` are saved together, or not at all. */
export async function inTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await db.connect();
  try {
    await tx.query('begin');
    const result = await work(tx);
    await tx.query('commit');
    tx.release();
    return result;
  } catch (error) {
    // If the rollback also fails, the connection is broken: throw it away.
    const broken = await tx.query('rollback').then(() => false, () => true);
    tx.release(broken);
    throw error;
  }
}

/** Creates the tables. The lock stops two services from doing it at the same moment. */
export async function prepareDatabase() {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await inTransaction(async (tx) => {
    await tx.query('select pg_advisory_xact_lock(21)');
    await tx.query(schema);
  });
}
