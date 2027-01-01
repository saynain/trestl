import type { Database } from './db.ts';
import type { Project, WorkItem } from '../shared/types.ts';
import { parseIdentifier } from '../shared/identifiers.ts';

/** Minimum width only: 99 is followed by 100, without truncation. */
export const formatItemIdentifier = (prefix: string, number: string | number) =>
  `${prefix}-${String(number).padStart(2, '0')}`;

/** Prefix of items without a project, so no project may take it as its key. */
export const inboxPrefix = 'INBOX';

/**
 * Keys a project cannot take: the current and former keys of other projects, and prefixes that
 * items elsewhere in the workspace carry or used to carry. Reusing one would make an old
 * identifier lead to a different item.
 */
export async function reservedProjectKeys(
  db: Pick<Database, 'query'>,
  workspaceId: string,
  projectId?: string,
): Promise<Set<string>> {
  const { rows } = await db.query<{ prefix: string }>(
    `WITH others AS (
       SELECT data FROM entities
       WHERE collection='items' AND COALESCE(data->>'workspaceId','default')=$1
         AND ($2::text IS NULL OR data->>'projectId' IS DISTINCT FROM $2::text)
     ), projects AS (
       SELECT data FROM entities
       WHERE collection='projects' AND COALESCE(data->>'workspaceId','default')=$1
         AND ($2::text IS NULL OR id<>$2::text)
     ), identifiers AS (
       SELECT data->>'identifier' AS identifier FROM others
       UNION
       SELECT jsonb_array_elements_text(data->'formerIdentifiers') FROM others
       WHERE data ? 'formerIdentifiers'
     )
     SELECT upper(substring(identifier from '^(.+)-[0-9]+$')) AS prefix FROM identifiers
     WHERE identifier ~ '^.+-[0-9]+$'
     UNION SELECT upper(data->>'key') FROM projects
     UNION SELECT upper(jsonb_array_elements_text(data->'formerKeys')) FROM projects
     WHERE data ? 'formerKeys'`,
    [workspaceId, projectId ?? null],
  );
  return new Set([inboxPrefix, ...rows.map((row) => row.prefix)]);
}

/** The UPSERT reserves a number atomically and keeps deleted numbers consumed. */
export async function nextItemIdentifier(
  db: Database,
  projectId: string | null,
  workspaceId: string,
): Promise<string> {
  const project = projectId
    ? (
        await db.query<{ key: string }>(
          `SELECT data->>'key' AS key FROM entities WHERE collection='projects' AND id=$1`,
          [projectId],
        )
      ).rows[0]
    : null;
  const { rows } = await db.query<{ number: string }>(
    `INSERT INTO item_counters(workspace_id, project_id, last_number) VALUES ($1,$2,1)
     ON CONFLICT(workspace_id, project_id) DO UPDATE
     SET last_number=item_counters.last_number+1
     RETURNING last_number::text AS number`,
    [workspaceId, projectId ?? ''],
  );
  return formatItemIdentifier(project?.key ?? inboxPrefix, rows[0]!.number);
}

/** Whether the project ever numbered an item, so its key may appear in old references. */
export async function hasNumberedItems(
  db: Pick<Database, 'query'>,
  projectId: string,
): Promise<boolean> {
  return !!(await db.query('SELECT 1 FROM item_counters WHERE project_id=$1 LIMIT 1', [projectId]))
    .rows.length;
}

/**
 * Finds an item by its current identifier or one it had before. Callers must check access
 * afterwards, and answer as if nothing was found when it is missing.
 */
export async function findItemByIdentifier(
  db: Pick<Database, 'query'>,
  workspaceId: string,
  reference: string,
): Promise<WorkItem | null> {
  const parsed = parseIdentifier(reference);
  // Older installations can hold duplicates from before keys were reserved. The project that has
  // the key now comes first.
  const current = await db.query<{ data: WorkItem }>(
    `SELECT i.data FROM entities i
     LEFT JOIN entities p ON p.collection='projects' AND p.id=i.data->>'projectId'
     WHERE i.collection='items' AND upper(i.data->>'identifier')=upper($2)
       AND COALESCE(i.data->>'workspaceId','default')=$1
     ORDER BY COALESCE(upper(p.data->>'key')=$3,false) DESC, i.id LIMIT 1`,
    [workspaceId, reference.trim(), parsed?.prefix ?? ''],
  );
  if (current.rows[0] || !parsed) return current.rows[0]?.data ?? null;
  // A renamed project: the number still belongs to the same item.
  const renamed = await db.query<{ data: WorkItem }>(
    `SELECT i.data FROM entities p
     JOIN entities i ON i.collection='items' AND i.data->>'projectId'=p.id
     WHERE p.collection='projects' AND COALESCE(p.data->>'workspaceId','default')=$1
       AND p.data->'formerKeys' ? $2
       AND i.data->>'identifier' ~ ('-0*' || $3 || '$')
     ORDER BY i.id LIMIT 1`,
    [workspaceId, parsed.prefix, parsed.number.replace(/^0+(?=.)/, '')],
  );
  if (renamed.rows[0]) return renamed.rows[0].data;
  // An item that has since moved to another project.
  const moved = await db.query<{ data: WorkItem }>(
    `SELECT data FROM entities
     WHERE collection='items' AND COALESCE(data->>'workspaceId','default')=$1
       AND data @> jsonb_build_object('formerIdentifiers', jsonb_build_array($2::text))
     ORDER BY id LIMIT 1`,
    [workspaceId, reference.trim().toUpperCase()],
  );
  return moved.rows[0]?.data ?? null;
}

/**
 * Projects renamed before former keys were recorded: recover them from the identifiers their items
 * still carry. A prefix that another project also has or uses is reported and left alone.
 */
export async function migrateFormerKeys(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    const started = await tx.query(
      `INSERT INTO entities(collection,id,data) VALUES ('system','project-former-keys-v1','{}')
       ON CONFLICT DO NOTHING RETURNING id`,
    );
    if (!started.rows.length) return;
    const projects = (
      await tx.query<{ data: Project }>("SELECT data FROM entities WHERE collection='projects'")
    ).rows.map((row) => row.data);
    const used = (
      await tx.query<{ workspace: string; project: string | null; prefix: string; items: number }>(
        `SELECT COALESCE(data->>'workspaceId','default') AS workspace, data->>'projectId' AS project,
           upper(substring(data->>'identifier' from '^(.+)-[0-9]+$')) AS prefix, count(*)::integer AS items
         FROM entities WHERE collection='items' AND data->>'identifier' ~ '^.+-[0-9]+$'
         GROUP BY 1,2,3 ORDER BY 1,2,3`,
      )
    ).rows;
    for (const project of projects) {
      const workspace = project.workspaceId ?? 'default';
      const inWorkspace = projects.filter(
        (other) => other.id !== project.id && (other.workspaceId ?? 'default') === workspace,
      );
      const recovered: string[] = [];
      for (const { prefix, items } of used.filter((row) => row.project === project.id)) {
        if (prefix === project.key?.toUpperCase()) continue;
        const contested =
          prefix === inboxPrefix ||
          inWorkspace.some((other) => other.key?.toUpperCase() === prefix) ||
          used.some(
            (row) =>
              row.workspace === workspace && row.project !== project.id && row.prefix === prefix,
          );
        if (contested)
          console.warn(
            `Project ${project.key}: ${items} work item(s) still use the earlier key ${prefix}, which is also used elsewhere. ${prefix} was not recorded as a former key of ${project.key}.`,
          );
        else recovered.push(prefix);
      }
      if (recovered.length)
        await tx.query(
          `UPDATE entities SET data=jsonb_set(data,'{formerKeys}',$2::jsonb)
           WHERE collection='projects' AND id=$1`,
          [project.id, JSON.stringify(recovered)],
        );
    }
  });
}

/**
 * Gives every item in the project its current key and keeps the numbers. Former keys cover the old
 * identifiers; any other prefix is kept on the item. Item revisions stay as they are, because
 * nothing an editor could overwrite has changed.
 *
 * Identifiers that another item has or had are skipped, which only happens in installations from
 * before keys were reserved. Returns the number of changed and skipped items.
 */
export async function applyProjectKey(
  db: Pick<Database, 'query'>,
  projectId: string,
): Promise<{ changed: number; skipped: number }> {
  const project = (
    await db.query<{ data: Project }>(
      "SELECT data FROM entities WHERE collection='projects' AND id=$1",
      [projectId],
    )
  ).rows[0]!.data;
  const pending = `collection='items' AND data->>'projectId'=$1
    AND data->>'identifier' ~ '^.+-[0-9]+$'
    AND data->>'identifier' <> $2::text || '-' || substring(data->>'identifier' from '([0-9]+)$')`;
  const workspace = project.workspaceId ?? 'default';
  // Normally empty, so the update below can stay a plain statement over the project's own items.
  const taken = (
    await db.query<{ number: string }>(
      `SELECT substring(identifier from '([0-9]+)$')::numeric::text AS number FROM (
         SELECT data->>'identifier' AS identifier FROM entities
         WHERE collection='items' AND COALESCE(data->>'workspaceId','default')=$1
           AND data->>'projectId' IS DISTINCT FROM $2::text
         UNION ALL
         SELECT jsonb_array_elements_text(data->'formerIdentifiers') FROM entities
         WHERE collection='items' AND COALESCE(data->>'workspaceId','default')=$1
           AND data->>'projectId' IS DISTINCT FROM $2::text AND data ? 'formerIdentifiers'
       ) others WHERE upper(identifier) ~ ('^' || $3::text || '-[0-9]+$')
       UNION
       SELECT substring(data->>'identifier' from '([0-9]+)$')::numeric::text FROM entities
       WHERE collection='items' AND data->>'projectId'=$2::text
         AND data->>'identifier' ~ '^.+-[0-9]+$'
       GROUP BY 1 HAVING count(*)>1`,
      [workspace, projectId, project.key],
    )
  ).rows.map((row) => row.number);
  const free = `NOT substring(data->>'identifier' from '([0-9]+)$')::numeric::text = ANY($3::text[])`;
  const skipped = taken.length
    ? (
        await db.query<{ count: number }>(
          `SELECT count(*)::integer AS count FROM entities WHERE ${pending} AND NOT (${free})`,
          [projectId, project.key, taken],
        )
      ).rows[0]!.count
    : 0;
  const changed = await db.query<{ count: number }>(
    `WITH updated AS (
       UPDATE entities SET data=data
         || jsonb_build_object('identifier',
              $2::text || '-' || substring(data->>'identifier' from '([0-9]+)$'))
         || CASE WHEN upper(substring(data->>'identifier' from '^(.+)-[0-9]+$')) = ANY($4::text[])
              THEN '{}'::jsonb
              ELSE jsonb_build_object('formerIdentifiers',
                COALESCE(data->'formerIdentifiers','[]'::jsonb)
                || to_jsonb(upper(data->>'identifier'))) END
       WHERE ${pending} AND ${free}
       RETURNING 1
     ) SELECT count(*)::integer AS count FROM updated`,
    [projectId, project.key, taken, [project.key, ...(project.formerKeys ?? [])]],
  );
  return { changed: changed.rows[0]!.count, skipped };
}

/** Projects renamed before items followed along: give their items the current key, once. */
export async function migrateProjectItemKeys(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    const started = await tx.query(
      `INSERT INTO entities(collection,id,data) VALUES ('system','project-item-keys-v1','{}')
       ON CONFLICT DO NOTHING RETURNING id`,
    );
    if (!started.rows.length) return;
    const projects = await tx.query<{ id: string; key: string }>(
      "SELECT id, data->>'key' AS key FROM entities WHERE collection='projects' ORDER BY id",
    );
    for (const { id, key } of projects.rows) {
      const { changed, skipped } = await applyProjectKey(tx, id);
      if (changed) console.log(`Project ${key}: ${changed} work item(s) now use its current key.`);
      if (skipped)
        console.warn(
          `Project ${key}: ${skipped} work item(s) keep an earlier key, because their new identifier already belongs to another item.`,
        );
    }
  });
}

/** One-time renumbering, with an audit map and counters committed together. */
export async function migrateItemIdentifiers(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query(`CREATE TABLE IF NOT EXISTS item_counters (
      workspace_id TEXT NOT NULL, project_id TEXT NOT NULL, last_number BIGINT NOT NULL,
      PRIMARY KEY(workspace_id,project_id)
    )`);
    await tx.query(`CREATE TABLE IF NOT EXISTS item_identifier_changes (
      item_id TEXT PRIMARY KEY, old_identifier TEXT NOT NULL, new_identifier TEXT NOT NULL
    )`);
    await tx.query(`INSERT INTO entities(collection,id,data)
      VALUES ('system','project-item-numbering-v1','{}') ON CONFLICT DO NOTHING`);
    const marker = (
      await tx.query<{ data: { complete?: boolean } }>(
        `SELECT data FROM entities WHERE collection='system' AND id='project-item-numbering-v1' FOR UPDATE`,
      )
    ).rows[0]!;
    if (marker.data.complete) return;

    // Preserve the old numeric order within each project (including gaps), with
    // deterministic fallbacks for legacy identifiers without a numeric suffix.
    await tx.query(`CREATE TEMP TABLE renumbered_items ON COMMIT DROP AS
      SELECT i.id, i.data->>'identifier' AS old_identifier,
        COALESCE(i.data->>'workspaceId','default') AS workspace_id,
        COALESCE(i.data->>'projectId','') AS project_id,
        COALESCE(p.data->>'key','INBOX') AS prefix,
        row_number() OVER (
          PARTITION BY COALESCE(i.data->>'workspaceId','default'), COALESCE(i.data->>'projectId','')
          ORDER BY substring(i.data->>'identifier' from '([0-9]+)$')::numeric NULLS LAST,
            i.data->>'createdAt', i.id
        ) AS number
      FROM entities i LEFT JOIN entities p
        ON p.collection='projects' AND p.id=i.data->>'projectId'
      WHERE i.collection='items'`);
    await tx.query(`INSERT INTO item_identifier_changes(item_id,old_identifier,new_identifier)
      SELECT id,old_identifier,prefix || '-' || CASE WHEN number<10 THEN '0' ELSE '' END || number::text
      FROM renumbered_items`);
    await tx.query(`UPDATE entities e SET data=jsonb_set(e.data,'{identifier}',to_jsonb(c.new_identifier))
      || jsonb_build_object('revision',COALESCE((e.data->>'revision')::integer,0)+1)
      FROM item_identifier_changes c WHERE e.collection='items' AND e.id=c.item_id`);
    // Creation retries must return the migrated identifier, too.
    await tx.query(`UPDATE entities e SET data=jsonb_set(e.data,'{result,identifier}',to_jsonb(c.new_identifier))
      FROM item_identifier_changes c
      WHERE e.collection='idempotency' AND e.data->'result'->>'id'=c.item_id
        AND e.data->'result' ? 'identifier'`);
    await tx.query(`INSERT INTO item_counters(workspace_id,project_id,last_number)
      SELECT workspace_id,project_id,max(number) FROM renumbered_items GROUP BY workspace_id,project_id
      ON CONFLICT(workspace_id,project_id) DO UPDATE SET last_number=EXCLUDED.last_number`);
    await tx.query(`UPDATE entities SET data='{"complete":true}'
      WHERE collection='system' AND id='project-item-numbering-v1'`);
  });
}
