import type { CanvasPresence } from '../shared/canvas-collaboration.ts';
import { initializeSchema, type Database } from './db.ts';

export const editorLimit = 40;
type Room = { workspace: string; canvasId: string };
type Entry = { version: string; presence: CanvasPresence | null };
export type Roster = Map<string, Entry>;

// Shared, disposable state only. A restart or failover can empty an unlogged
// table. A socket without a valid lease must rejoin through the normal handshake.
// Keep this out of entities, the bootstrap counter and the write lock.
export async function sharedPresence(db: Database) {
  await initializeSchema(db, async (tx) => {
    await tx.query(`CREATE UNLOGGED TABLE IF NOT EXISTS canvas_peers (
    peer_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, canvas_id TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL, version BIGINT NOT NULL DEFAULT 0,
    profile JSONB, selection JSONB)`);
    await tx.query(
      'CREATE INDEX IF NOT EXISTS canvas_peers_room ON canvas_peers(workspace_id,canvas_id)',
    );
    await tx.query('CREATE INDEX IF NOT EXISTS canvas_peers_expiry ON canvas_peers(expires_at)');
  });

  async function reserve(room: Room, id: string) {
    return db.transaction(async (tx) => {
      // Serialize just admissions to this canvas, including simultaneous upgrades
      // on different servers. A failed upgrade never publishes a profile.
      const locked = await tx.query(
        "SELECT id FROM entities WHERE collection='canvases' AND id=$1 FOR UPDATE",
        [room.canvasId],
      );
      if (!locked.rows.length) return false;
      const result = await tx.query(
        `INSERT INTO canvas_peers(workspace_id,canvas_id,peer_id,expires_at)
         SELECT $1,$2,$3,clock_timestamp()+interval '35 seconds'
         WHERE (SELECT COUNT(*) FROM canvas_peers
           WHERE workspace_id=$1 AND canvas_id=$2 AND expires_at>clock_timestamp()) < $4
         RETURNING peer_id`,
        [room.workspace, room.canvasId, id, editorLimit],
      );
      return !!result.rows.length;
    });
  }

  async function lockLease(tx: Database, id: string) {
    const result = await tx.query(
      'SELECT 1 FROM canvas_peers WHERE peer_id=$1 AND expires_at>clock_timestamp() FOR UPDATE',
      [id],
    );
    return !!result.rows.length;
  }
  async function renew(ids: string[]) {
    const result = await db.query<{ peer_id: string }>(
      `UPDATE canvas_peers SET expires_at=clock_timestamp()+interval '35 seconds'
       WHERE peer_id=ANY($1::text[]) AND expires_at>clock_timestamp() RETURNING peer_id`,
      [ids],
    );
    return new Set(result.rows.map((row) => row.peer_id));
  }
  async function leave(ids: string[]) {
    await db.query('DELETE FROM canvas_peers WHERE peer_id=ANY($1::text[])', [ids]);
  }
  async function clear(ids: string[]) {
    await db.query(
      'UPDATE canvas_peers SET profile=NULL, selection=NULL, version=version+1 WHERE peer_id=ANY($1::text[])',
      [ids],
    );
  }
  async function prune() {
    await db.query('DELETE FROM canvas_peers WHERE expires_at<=NOW()');
  }

  // Only the socket's server writes its row. Separate large selections so a
  // pointer movement does not have to rewrite thousands of element IDs.
  async function publish(updates: CanvasPresence[]) {
    await db.query(
      `UPDATE canvas_peers p SET profile=u.profile,
         selection=COALESCE(u.selection,p.selection), version=p.version+1
       FROM jsonb_to_recordset($1::jsonb) AS u(profile jsonb, selection jsonb)
       WHERE p.peer_id=u.profile->>'id' AND p.expires_at>clock_timestamp()`,
      [
        JSON.stringify(
          updates.map(({ selectedElementIds, ...profile }) => ({
            profile,
            selection: selectedElementIds,
          })),
        ),
      ],
    );
  }

  // Compare per-peer versions instead of a global cursor. Concurrent commits,
  // dropped notifications and expired rows all converge on the same roster.
  async function read(room: Room, previous: Roster, local: Set<string>) {
    const result = await db.query<{
      peer_id: string;
      version: string;
      profile: CanvasPresence | null;
      selection: CanvasPresence['selectedElementIds'] | null;
    }>(
      `SELECT peer_id,version::text,
         CASE WHEN changed THEN profile END AS profile,
         CASE WHEN changed THEN selection END AS selection
       FROM (SELECT *, peer_id <> ALL($4::text[]) AND (peer_id || ':' || version::text) <> ALL($3::text[]) AS changed
             FROM canvas_peers WHERE workspace_id=$1 AND canvas_id=$2
             AND expires_at>NOW()) AS live ORDER BY peer_id`,
      [
        room.workspace,
        room.canvasId,
        [...previous].map(([id, entry]) => id + ':' + entry.version),
        [...local],
      ],
    );
    const next: Roster = new Map();
    const live = new Set<string>();
    let changed = false;
    for (const row of result.rows) {
      if (local.has(row.peer_id)) {
        live.add(row.peer_id);
        continue;
      }
      const cached = previous.get(row.peer_id);
      if (cached?.version === row.version) next.set(row.peer_id, cached);
      else {
        changed = true;
        if (row.profile && row.selection) row.profile.selectedElementIds = row.selection;
        next.set(row.peer_id, { version: row.version, presence: row.profile });
      }
    }
    return { live, remote: changed || next.size !== previous.size ? next : previous };
  }
  return { reserve, lockLease, renew, leave, prune, publish, read, clear };
}
