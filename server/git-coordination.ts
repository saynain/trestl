import { randomUUID } from 'node:crypto';
import type { Database, Store } from './db.ts';
import type { Integration } from './git-sync.ts';

type Reader = Pick<Database, 'query'>;

// Use the same clock for incremental import cursors, retries and lease expiry,
// even when consecutive turns run on hosts with different system clocks.
export async function databaseTime(s: Reader) {
  const { rows } = await s.query<{ ms: string }>(
    'SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS ms',
  );
  return Number(rows[0]!.ms);
}

// Separate from entities: claiming work, heartbeats and idle polls must never
// invalidate the bootstrap cache. No connection is held during provider I/O.
export async function initializeGitSchedule(db: Database) {
  await db.query(`CREATE TABLE IF NOT EXISTS git_sync_schedule (
    integration_id text PRIMARY KEY,
    lease_id text,
    expires_at timestamptz,
    last_turn timestamptz,
    last_poll timestamptz,
    polling boolean NOT NULL DEFAULT false,
    requested boolean NOT NULL DEFAULT false
  )`);
  await db.query(`CREATE INDEX IF NOT EXISTS git_jobs_due
    ON entities (((data->>'retryAt')::bigint), (data->>'integrationId')) WHERE collection='gitJobs'`);
  await db.query(`CREATE INDEX IF NOT EXISTS git_jobs_repository
    ON entities ((data->>'integrationId')) WHERE collection='gitJobs'`);
  await db.query(`CREATE INDEX IF NOT EXISTS git_jobs_item
    ON entities ((data->>'itemId')) WHERE collection='gitJobs'`);
  await db.query(`CREATE INDEX IF NOT EXISTS items_git_source
    ON entities ((data->'source'->>'integrationId')) WHERE collection='items' AND data->'source'->>'integrationId' IS NOT NULL`);
  await db.query(`CREATE INDEX IF NOT EXISTS imported_issues_repository
    ON entities ((data->>'integrationId')) WHERE collection='importedIssues'`);
  await db.query(`CREATE INDEX IF NOT EXISTS imported_comments_item
    ON entities ((data->>'itemId')) WHERE collection='importedComments'`);
}

// Run with the mutation lock during startup. A new replica must not reset a
// running lease, a retry interval, or a webhook awaiting reconciliation.
export async function backfillGitSchedule(s: Store) {
  await s.query(`INSERT INTO git_sync_schedule(integration_id,last_poll)
    SELECT id,(data->>'lastSyncedAt')::timestamptz FROM entities WHERE collection='integrations'
    ON CONFLICT DO NOTHING`);
}

// Hold the row through a settings change or disconnect so a new worker can't
// start between the check and the commit.
export async function syncBusy(s: Store, id: string) {
  const result = await s.query<{ busy: boolean }>(
    'SELECT expires_at > clock_timestamp() AS busy FROM git_sync_schedule WHERE integration_id=$1 FOR UPDATE',
    [id],
  );
  return !!result.rows[0]?.busy;
}

export async function requestPoll(s: Reader, i: Integration) {
  // Coalesce deliveries. A webhook arriving after the claim sets requested
  // again, even if the current worker is running on a different server.
  await s.query(
    `UPDATE git_sync_schedule SET requested=true
    WHERE integration_id=$1 AND NOT requested AND EXISTS (
      SELECT 1 FROM entities WHERE collection='integrations' AND id=$1 AND data->>'createdAt'=$2
    )`,
    [i.id, i.createdAt],
  );
}

export async function ownsLease(s: Reader, id: string, token: string, lock = false) {
  const result = await s.query(
    `SELECT 1 FROM git_sync_schedule WHERE integration_id=$1 AND lease_id=$2
      AND expires_at>clock_timestamp()` + (lock ? ' FOR UPDATE' : ''),
    [id, token],
  );
  return !!result.rows.length;
}

const lifetime = "interval '30 seconds'";
export class SyncLease {
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private timer?: NodeJS.Timeout;
  private renewing?: Promise<void>;

  constructor(
    private readonly db: Database,
    readonly integration: Integration,
    readonly token: string,
    readonly inbound: boolean,
  ) {}

  start() {
    this.timer = setInterval(() => {
      if (this.renewing || this.signal.aborted) return;
      this.renewing = this.db
        .query(
          `UPDATE git_sync_schedule SET expires_at=clock_timestamp()+${lifetime}
          WHERE integration_id=$1 AND lease_id=$2 AND expires_at>clock_timestamp()
          RETURNING integration_id`,
          [this.integration.id, this.token],
        )
        .then(({ rows }) => {
          if (!rows.length) this.controller.abort();
        })
        .catch(() => this.controller.abort())
        .finally(() => {
          this.renewing = undefined;
        });
    }, 10000);
    this.timer.unref();
  }

  // Transactions lock the lease before applying changes. A resumed process
  // must never overwrite a new owner's work or record a stale error.
  async check(transaction?: Reader) {
    this.signal.throwIfAborted();
    if (
      !(await ownsLease(transaction ?? this.db, this.integration.id, this.token, !!transaction))
    ) {
      this.controller.abort();
      throw new Error('Repository synchronization lease expired.');
    }
  }
  async polled(transaction: Reader) {
    await transaction.query(
      `UPDATE git_sync_schedule SET polling=false, last_poll=clock_timestamp()
       WHERE integration_id=$1 AND lease_id=$2`,
      [this.integration.id, this.token],
    );
  }
  cancel() {
    this.controller.abort();
  }
  async release() {
    clearInterval(this.timer);
    await this.renewing;
    await this.db.query(
      'UPDATE git_sync_schedule SET expires_at=NULL, lease_id=NULL WHERE integration_id=$1 AND lease_id=$2',
      [this.integration.id, this.token],
    );
  }
}

// Only hold locks for the claim itself. SKIP LOCKED lets other replicas pick
// unrelated repositories. An interrupted poll remains due on lease expiry.
export async function claimSync(db: Database, interval: number, manual?: Integration) {
  const periodic = Number.isFinite(interval) && interval >= 60000;
  const inbound = `(s.requested OR s.polling OR
    (($1::boolean OR i.data ? 'policy') AND
      (s.last_poll IS NULL OR s.last_poll<=now()-$2::double precision*interval '1 millisecond')))`;
  return db.transaction(async (tx) => {
    const candidate = (
      await tx.query<{ integration_id: string; inbound: boolean }>(
        manual
          ? `SELECT integration_id,true AS inbound FROM git_sync_schedule
          WHERE integration_id=$1 AND (expires_at IS NULL OR expires_at<=now())
          FOR UPDATE`
          : `SELECT s.integration_id,${inbound} AS inbound
          FROM git_sync_schedule s JOIN entities i ON i.collection='integrations' AND i.id=s.integration_id
          WHERE (s.expires_at IS NULL OR s.expires_at<=now()) AND (${inbound}
            OR s.integration_id IN (SELECT data->>'integrationId' FROM entities
              WHERE collection='gitJobs' AND NOT (data ? 'conflict') AND (data->>'retryAt')::bigint<=floor(extract(epoch FROM now())*1000)::bigint))
          ORDER BY s.last_turn NULLS FIRST, s.integration_id LIMIT 1 FOR UPDATE OF s SKIP LOCKED`,
        manual ? [manual.id] : [periodic, periodic ? interval : 300000],
      )
    ).rows[0];
    if (!candidate) return;
    // Read the latest cursor and permissions after acquiring the schedule row.
    const integration = (
      await tx.query<{ data: Integration }>(
        "SELECT data FROM entities WHERE collection='integrations' AND id=$1",
        [candidate.integration_id],
      )
    ).rows[0]?.data;
    if (
      !integration ||
      (manual &&
        (manual.createdAt !== integration.createdAt ||
          manual.projectId !== integration.projectId ||
          manual.connectionId !== integration.connectionId))
    )
      return;
    const token = randomUUID();
    await tx.query(
      `UPDATE git_sync_schedule SET lease_id=$2,expires_at=clock_timestamp()+${lifetime},
      polling=$3, requested=false, last_turn=clock_timestamp() WHERE integration_id=$1`,
      [integration.id, token, candidate.inbound],
    );
    return new SyncLease(db, integration, token, candidate.inbound);
  });
}
