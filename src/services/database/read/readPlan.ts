/** One SELECT statement of a read plan: 'all' = every row, 'get' = the first one. */
export type ReadStep = { op: 'all' | 'get'; sql: string; params: any[] };

/**
 * A read in several steps: the SELECT statements (yield) with the JS in between. DatabaseService runs one plan either on the main thread or with its
 * statements in the read worker (DbReadClient.ts): one logic, the same result.
 */
export type ReadPlan<T> = Generator<ReadStep, T, any>;

export const readAll = (sql: string, params: any[] = []): ReadStep => ({ op: 'all', sql, params });
export const readOne = (sql: string, params: any[] = []): ReadStep => ({ op: 'get', sql, params });
