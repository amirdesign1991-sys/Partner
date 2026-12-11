export interface DbRunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface AsyncDb {
  dialect: 'node-sqlite' | 'cloudflare-d1';
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>;
  run(sql: string, ...params: unknown[]): Promise<DbRunResult>;
  exec(sql: string): Promise<void>;
}

// Minimal Cloudflare D1 structural types so tsc passes cleanly without extra global typings
export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ meta?: { changes?: number; last_row_id?: number } }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  exec?(query: string): Promise<unknown>;
}

export interface NodeSqliteSyncLike {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes?: number | bigint; lastInsertRowid?: number | bigint };
  };
  exec(sql: string): void;
}

function normalizeParam(value: unknown): string | number | bigint | Uint8Array | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value;
  if (value instanceof Uint8Array) return value;
  return String(value);
}

export function createNodeSqliteAdapter(sqliteDb: NodeSqliteSyncLike): AsyncDb {
  return {
    dialect: 'node-sqlite',
    async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined> {
      const normalized = params.map(normalizeParam);
      const row = sqliteDb.prepare(sql).get(...normalized);
      return (row as T | undefined) ?? undefined;
    },
    async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
      const normalized = params.map(normalizeParam);
      return sqliteDb.prepare(sql).all(...normalized) as T[];
    },
    async run(sql: string, ...params: unknown[]): Promise<DbRunResult> {
      const normalized = params.map(normalizeParam);
      const res = sqliteDb.prepare(sql).run(...normalized);
      return {
        changes: Number(res.changes ?? 0),
        lastInsertRowid: Number(res.lastInsertRowid ?? 0),
      };
    },
    async exec(sql: string): Promise<void> {
      sqliteDb.exec(sql);
    },
  };
}

export function createD1Adapter(d1: D1DatabaseLike): AsyncDb {
  return {
    dialect: 'cloudflare-d1',
    async get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined> {
      const normalized = params.map(normalizeParam);
      const row = await d1.prepare(sql).bind(...normalized).first<T>();
      return row ?? undefined;
    },
    async all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
      const normalized = params.map(normalizeParam);
      const res = await d1.prepare(sql).bind(...normalized).all<T>();
      return res.results ?? [];
    },
    async run(sql: string, ...params: unknown[]): Promise<DbRunResult> {
      const normalized = params.map(normalizeParam);
      const res = await d1.prepare(sql).bind(...normalized).run();
      return {
        changes: Number(res.meta?.changes ?? 0),
        lastInsertRowid: Number(res.meta?.last_row_id ?? 0),
      };
    },
    async exec(sql: string): Promise<void> {
      if (d1.exec) {
        await d1.exec(sql);
      } else {
        await d1.prepare(sql).run();
      }
    },
  };
}
