import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { initializeGitSchedule } from './git-coordination.ts';
import {
  createIdentifierHistory,
  migrateFormerKeys,
  migrateItemIdentifiers,
  migrateProjectItemKeys,
} from './item-identifiers.ts';
import { connectionDays } from './oauth/lifetime.ts';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

export interface Database {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  transaction<T>(fn: (db: Database) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export async function openDatabase(
  options: { databaseUrl?: string; dataDir?: string; initialize?: boolean } = {},
): Promise<Database> {
  let db: Database;
  if (options.databaseUrl) {
    const pool = new pg.Pool({
      connectionString: options.databaseUrl,
      connectionTimeoutMillis: 3000,
    });
    // Idle clients can disconnect during a PostgreSQL restart. pg removes the
    // failed client; handling this event lets the pool reconnect on later queries.
    pool.on('error', () => {
      console.error('PostgreSQL idle connection lost; the pool will reconnect.');
    });
    db = {
      query: async <T>(sql: string, params?: unknown[]) => ({
        rows: (await pool.query(sql, params)).rows as T[],
      }),
      transaction: async (fn) => {
        const client = await pool.connect();
        const tx: Database = {
          query: async <T>(sql: string, params?: unknown[]) => ({
            rows: (await client.query(sql, params)).rows as T[],
          }),
          transaction: async (inner) => inner(tx),
          close: async () => {},
        };
        try {
          await client.query('BEGIN');
          const result = await fn(tx);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  } else {
    const dataDir =
      options.dataDir === ':memory:' ? undefined : resolve(options.dataDir ?? '.data');
    if (dataDir) await mkdir(dataDir, { recursive: true });
    const engine = new PGlite(dataDir);
    db = {
      query: async <T>(sql: string, params?: unknown[]) => ({
        rows: (await engine.query<T>(sql, params)).rows,
      }),
      transaction: (fn) =>
        engine.transaction(async (raw) => {
          const tx: Database = {
            query: async <T>(sql: string, params?: unknown[]) => ({
              rows: (await raw.query<T>(sql, params)).rows,
            }),
            transaction: async (inner) => inner(tx),
            close: async () => {},
          };
          return fn(tx);
        }),
      close: () => engine.close(),
    };
  }
  if (options.initialize !== false) {
    try {
      await initializeSchema(db, initializeCore);
    } catch (error) {
      await db.close();
      throw error;
    }
  }
  return db;
}

// CREATE IF NOT EXISTS alone can race in the PostgreSQL catalogs when new
// replicas start together. Release the lock automatically on commit or failure.
export async function initializeSchema(db: Database, setup: (tx: Database) => Promise<void>) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('trestl:initialize'))");
    await setup(tx);
  });
}

async function initializeCore(db: Database) {
  await db.query(
    `CREATE TABLE IF NOT EXISTS entities (collection TEXT NOT NULL, id TEXT NOT NULL, data JSONB NOT NULL, PRIMARY KEY(collection,id))`,
  );
  await db.query(`CREATE INDEX IF NOT EXISTS entities_data_gin ON entities USING GIN(data)`);
  await db.query(
    `CREATE INDEX IF NOT EXISTS entities_workspace ON entities(collection, (COALESCE(data->>'workspaceId','default')))`,
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS activity_item_date ON entities((data->>'itemId'),(data->>'createdAt')) WHERE collection='activity'`,
  );
  // A database trigger also observes integration writes and direct SQL updates.
  // The counter changes in the writer's transaction, so rolled-back changes
  // never invalidate a successful bootstrap response.
  await db.query(
    `CREATE TABLE IF NOT EXISTS bootstrap_revision (id INTEGER PRIMARY KEY CHECK (id=1), revision BIGINT NOT NULL)`,
  );
  await db.query(`INSERT INTO bootstrap_revision(id,revision) VALUES (1,0) ON CONFLICT DO NOTHING`);
  await db.query(`CREATE OR REPLACE FUNCTION bump_bootstrap_revision() RETURNS trigger AS $$
    BEGIN
      UPDATE bootstrap_revision SET revision=revision+1 WHERE id=1;
      RETURN NULL;
    END;
    $$ LANGUAGE plpgsql`);
  // Both statements run in the schema transaction so the trigger has no gap.
  await db.query(`DROP TRIGGER IF EXISTS entities_bootstrap_revision ON entities`);
  await db.query(`CREATE TRIGGER entities_bootstrap_revision
      AFTER INSERT OR UPDATE OR DELETE ON entities
      FOR EACH STATEMENT EXECUTE FUNCTION bump_bootstrap_revision()`);
  await db.query(
    `CREATE TABLE IF NOT EXISTS credentials (user_id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL)`,
  );
  await db.query(
    `CREATE TABLE IF NOT EXISTS item_images (
      id TEXT PRIMARY KEY,
      creator_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      item_id TEXT,
      mime_type TEXT NOT NULL,
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
  );
  await db.query(
    `CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL)`,
  );
  await db.query(
    `CREATE TABLE IF NOT EXISTS tokens (id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, scope TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL)`,
  );
  // OAuth for MCP clients (server/oauth): registered apps, one-use codes, grants and their tokens.
  await db.query(`CREATE TABLE IF NOT EXISTS oauth_clients (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, client_uri TEXT, logo_uri TEXT,
    redirect_uris JSONB NOT NULL, grant_types JSONB NOT NULL, scope TEXT,
    created_at TIMESTAMPTZ NOT NULL, last_used_at TIMESTAMPTZ)`);
  await db.query(`CREATE TABLE IF NOT EXISTS oauth_grants (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
    client_id TEXT NOT NULL, client_name TEXT NOT NULL, client_uri TEXT,
    redirect_host TEXT NOT NULL, scope TEXT NOT NULL CHECK (scope IN ('read','write')),
    resource TEXT NOT NULL, offline BOOLEAN NOT NULL, created_at TIMESTAMPTZ NOT NULL,
    last_used_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ)`);
  await db.query('CREATE INDEX IF NOT EXISTS oauth_grants_user ON oauth_grants(user_id)');
  // Every connection ends a fixed time after approval (OAUTH_CONNECTION_DAYS). Connections
  // made before this column existed end that long after they were made.
  await db.query('ALTER TABLE oauth_grants ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ');
  await db.query(
    'UPDATE oauth_grants SET expires_at = created_at + make_interval(days => $1::integer) WHERE expires_at IS NULL',
    [connectionDays()],
  );
  await db.query(`CREATE TABLE IF NOT EXISTS oauth_codes (
    hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL, user_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
    scope TEXT NOT NULL, resource TEXT NOT NULL, offline BOOLEAN NOT NULL,
    client_name TEXT NOT NULL, client_uri TEXT, expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ, grant_id TEXT)`);
  await db.query(`CREATE TABLE IF NOT EXISTS oauth_tokens (
    hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('access','refresh')),
    scope TEXT NOT NULL CHECK (scope IN ('read','write')),
    expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL,
    rotated_at TIMESTAMPTZ, successor TEXT)`);
  await db.query('CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens(grant_id)');
  await initializeGitSchedule(db);
  await migrateItemIdentifiers(db);
  await db.query(
    `CREATE INDEX IF NOT EXISTS entities_item_identifier ON entities((upper(data->>'identifier') COLLATE "C")) WHERE collection='items'`,
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS entities_item_project ON entities((data->>'projectId')) WHERE collection='items'`,
  );
  await createIdentifierHistory(db);
  await migrateFormerKeys(db);
  await migrateProjectItemKeys(db);
}
export function makeStore(db: Database) {
  return {
    query: <T>(sql: string, params?: unknown[]) => db.query<T>(sql, params),
    async list<T>(collection: string): Promise<T[]> {
      return (
        await db.query<{ data: T }>('SELECT data FROM entities WHERE collection=$1 ORDER BY id', [
          collection,
        ])
      ).rows.map((row) => row.data);
    },
    async listWorkspace<T>(collection: string, workspaceId: string): Promise<T[]> {
      return (
        await db.query<{ data: T }>(
          `SELECT data FROM entities WHERE collection=$1 AND COALESCE(data->>'workspaceId','default')=$2 ORDER BY id`,
          [collection, workspaceId],
        )
      ).rows.map((row) => row.data);
    },
    async get<T>(collection: string, id: string): Promise<T | null> {
      return (
        (
          await db.query<{ data: T }>('SELECT data FROM entities WHERE collection=$1 AND id=$2', [
            collection,
            id,
          ])
        ).rows[0]?.data ?? null
      );
    },
    async put<T extends { id: string }>(
      collection: string,
      entity: T,
      expectedRevision?: number,
    ): Promise<T> {
      if (collection === 'items') {
        const result = await db.query<{ data: T }>(
          `INSERT INTO entities(collection,id,data) VALUES ($1,$2,$3::jsonb || jsonb_build_object('revision',1))
           ON CONFLICT(collection,id) DO UPDATE SET data=EXCLUDED.data || jsonb_build_object('revision',COALESCE((entities.data->>'revision')::integer,0)+1)
           WHERE $4::integer IS NULL OR COALESCE((entities.data->>'revision')::integer,0)=$4
           RETURNING data`,
          [collection, entity.id, JSON.stringify(entity), expectedRevision ?? null],
        );
        if (!result.rows[0])
          throw Object.assign(new Error('Work item changed. Read it again before updating.'), {
            statusCode: 409,
          });
        return result.rows[0].data;
      }
      await db.query(
        'INSERT INTO entities(collection,id,data) VALUES ($1,$2,$3::jsonb) ON CONFLICT(collection,id) DO UPDATE SET data=EXCLUDED.data',
        [collection, entity.id, JSON.stringify(entity)],
      );
      return entity;
    },
    async remove(collection: string, id: string): Promise<void> {
      await db.query('DELETE FROM entities WHERE collection=$1 AND id=$2', [collection, id]);
    },
  };
}
export type Store = ReturnType<typeof makeStore>;
