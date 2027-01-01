import type { Database } from './db.ts';
import type { Project, WorkItem } from '../shared/types.ts';
import { parseIdentifier } from '../shared/identifiers.ts';

/** Minimum width only: 99 is followed by 100, without truncation. */
export const formatItemIdentifier = (prefix: string, number: string | number) =>
  `${prefix}-${String(number).padStart(2, '0')}`;

/** Prefix of items without a project, so no project may take it as its key. */
export const inboxPrefix = 'INBOX';

/**
 * Every identifier with the prefix: `.` follows `-`. Unlike LIKE with a parameter, the range can
 * always use an index.
 */
const withPrefix = (identifier: string, prefix: string) =>
  `${identifier} >= ${prefix}::text || '-' AND ${identifier} < ${prefix}::text || '.'
   AND ${identifier} ~ '^.+-[0-9]+$'`;
const currentIdentifier = `upper(data->>'identifier') COLLATE "C"`;

/** Numbers used after a prefix, on current items or as recorded former identifiers. */
const usedNumbers = `SELECT substr(identifier, length($2::text)+2) AS number FROM (
    SELECT upper(data->>'identifier') COLLATE "C" AS identifier FROM entities
    WHERE collection='items' AND COALESCE(data->>'workspaceId','default')=$1
      AND ${withPrefix(currentIdentifier, '$2')}
    UNION ALL
    SELECT identifier FROM item_former_identifiers
    WHERE workspace_id=$1 AND ${withPrefix('identifier', '$2')}
  ) used`;

/**
 * Former identifiers, each with the one item it leads to. `project_id` is the project the item was
 * in when it had the identifier, or null for the inbox, and decides who may see it listed.
 * Identifiers of deleted items stay, so an old reference never leads to a different item.
 */
export async function createIdentifierHistory(db: Database): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS item_former_identifiers (
    workspace_id TEXT NOT NULL, identifier TEXT COLLATE "C" NOT NULL,
    item_id TEXT NOT NULL, project_id TEXT, PRIMARY KEY(workspace_id,identifier)
  )`);
  await db.query(
    'CREATE INDEX IF NOT EXISTS item_former_identifiers_item ON item_former_identifiers(item_id)',
  );
}

/** Keeps the item's identifier leading to it. Call before the item moves or is deleted. */
export async function recordIdentifier(db: Pick<Database, 'query'>, item: WorkItem): Promise<void> {
  // Older installations can hold duplicates. Another item that still has the identifier keeps it.
  await db.query(
    `INSERT INTO item_former_identifiers(workspace_id,identifier,item_id,project_id)
     SELECT $1,upper($2::text),$3,$4 WHERE NOT EXISTS (
       SELECT 1 FROM entities WHERE collection='items' AND id<>$3
         AND COALESCE(data->>'workspaceId','default')=$1
         AND upper(data->>'identifier') COLLATE "C"=upper($2::text)
     ) ON CONFLICT DO NOTHING`,
    [item.workspaceId ?? 'default', item.identifier, item.id, item.projectId ?? null],
  );
}

/**
 * Adds the former identifiers a person may see: those from the inbox or from projects they can
 * open. The others still work in lookups, but listing them would reveal a private project's key.
 */
export async function withFormerIdentifiers(
  db: Pick<Database, 'query'>,
  workspaceId: string,
  items: WorkItem[],
  projects: Pick<Project, 'id'>[],
): Promise<WorkItem[]> {
  if (!items.length) return items;
  const { rows } = await db.query<{ item: string; identifier: string }>(
    `SELECT item_id AS item, identifier FROM item_former_identifiers
     WHERE workspace_id=$1 AND item_id=ANY($2::text[])
       AND (project_id IS NULL OR project_id=ANY($3::text[])) ORDER BY identifier`,
    [workspaceId, items.map((item) => item.id), projects.map((project) => project.id)],
  );
  const byItem = new Map<string, string[]>();
  for (const { item, identifier } of rows)
    byItem.set(item, [...(byItem.get(item) ?? []), identifier]);
  return items.map((item) => {
    // A project that takes back an earlier key makes a former identifier current again.
    const former = byItem
      .get(item.id)
      ?.filter((identifier) => identifier !== item.identifier.toUpperCase());
    return former?.length ? { ...item, formerIdentifiers: former } : item;
  });
}

/**
 * Keys a project cannot take: the current and former keys of other projects, prefixes that items
 * elsewhere carry, and prefixes any item used to carry. That includes items that moved into this
 * project, because the key would give their former identifiers to other items. Only the project's
 * own former keys are exempt, which callers check.
 */
export async function isProjectKeyReserved(
  db: Pick<Database, 'query'>,
  workspaceId: string,
  key: string,
  projectId: string,
): Promise<boolean> {
  if (key === inboxPrefix) return true;
  const { rows } = await db.query<{ reserved: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM entities
       WHERE collection='projects' AND COALESCE(data->>'workspaceId','default')=$1 AND id<>$3
         AND (upper(data->>'key')=$2::text OR data->'formerKeys' ? $2::text)
     ) OR EXISTS (
       SELECT 1 FROM entities
       WHERE collection='items' AND COALESCE(data->>'workspaceId','default')=$1
         AND data->>'projectId' IS DISTINCT FROM $3::text
         AND ${withPrefix(currentIdentifier, '$2')}
     ) OR EXISTS (
       SELECT 1 FROM item_former_identifiers f
       JOIN entities i ON i.collection='items' AND i.id=f.item_id
       WHERE f.workspace_id=$1 AND ${withPrefix('f.identifier', '$2')}
     ) AS reserved`,
    [workspaceId, key, projectId],
  );
  return rows[0]!.reserved;
}

/** Every key `isProjectKeyReserved` refuses for a new project, for imports that pick free keys. */
export async function reservedProjectKeys(
  db: Pick<Database, 'query'>,
  workspaceId: string,
): Promise<Set<string>> {
  const { rows } = await db.query<{ prefix: string }>(
    `WITH projects AS (
       SELECT data FROM entities
       WHERE collection='projects' AND COALESCE(data->>'workspaceId','default')=$1
     ), identifiers AS (
       SELECT data->>'identifier' AS identifier FROM entities
       WHERE collection='items' AND COALESCE(data->>'workspaceId','default')=$1
       UNION ALL
       SELECT f.identifier FROM item_former_identifiers f
       JOIN entities i ON i.collection='items' AND i.id=f.item_id
       WHERE f.workspace_id=$1
     )
     SELECT DISTINCT upper(substring(identifier from '^(.+)-[0-9]+$')) AS prefix FROM identifiers
     WHERE identifier ~ '^.+-[0-9]+$'
     UNION SELECT upper(data->>'key') FROM projects
     UNION SELECT upper(jsonb_array_elements_text(data->'formerKeys')) FROM projects
     WHERE data ? 'formerKeys'`,
    [workspaceId],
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
  const prefix = project?.key ?? inboxPrefix;
  const { rows } = await db.query<{ number: string }>(
    `INSERT INTO item_counters(workspace_id, project_id, last_number) VALUES ($1,$2,1)
     ON CONFLICT(workspace_id, project_id) DO UPDATE
     SET last_number=item_counters.last_number+1
     RETURNING last_number::text AS number`,
    [workspaceId, projectId ?? ''],
  );
  const identifier = formatItemIdentifier(prefix, rows[0]!.number);
  const { taken } = (
    await db.query<{ taken: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM entities WHERE collection='items'
           AND COALESCE(data->>'workspaceId','default')=$1
           AND upper(data->>'identifier') COLLATE "C"=upper($2::text)
       ) OR EXISTS (
         SELECT 1 FROM item_former_identifiers WHERE workspace_id=$1 AND identifier=upper($2::text)
       ) AS taken`,
      [workspaceId, identifier],
    )
  ).rows[0]!;
  if (!taken) return identifier;
  // The key had an earlier life, for example in a deleted project. Continue after its numbers.
  const continued = await db.query<{ number: string }>(
    `UPDATE item_counters SET last_number=GREATEST(last_number,
       (SELECT max(number::numeric)::bigint FROM (${usedNumbers}) numbers))+1
     WHERE workspace_id=$1 AND project_id=$3 RETURNING last_number::text AS number`,
    [workspaceId, prefix.toUpperCase(), projectId ?? ''],
  );
  return formatItemIdentifier(prefix, continued.rows[0]!.number);
}

/** Whether the project ever numbered an item, so its key may appear in old references. */
export async function hasNumberedItems(
  db: Pick<Database, 'query'>,
  workspaceId: string,
  projectId: string,
): Promise<boolean> {
  return !!(
    await db.query('SELECT 1 FROM item_counters WHERE workspace_id=$1 AND project_id=$2', [
      workspaceId,
      projectId,
    ])
  ).rows.length;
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
  // `OLD-1` and `OLD-001` mean `OLD-01`, for current and former identifiers alike.
  const names = [reference.trim().toUpperCase()];
  if (parsed)
    names.push(formatItemIdentifier(parsed.prefix, parsed.number.replace(/^0+(?=.)/, '')));
  // Older installations can hold duplicates from before keys were reserved. The project that has
  // the key now comes first.
  const current = await db.query<{ data: WorkItem }>(
    `SELECT i.data FROM entities i
     LEFT JOIN entities p ON p.collection='projects' AND p.id=i.data->>'projectId'
     WHERE i.collection='items' AND upper(i.data->>'identifier') COLLATE "C"=ANY($2::text[])
       AND COALESCE(i.data->>'workspaceId','default')=$1
     ORDER BY COALESCE(upper(p.data->>'key')=$3,false) DESC, i.id LIMIT 1`,
    [workspaceId, names, parsed?.prefix ?? ''],
  );
  if (current.rows[0]) return current.rows[0].data;
  const former = await db.query<{ data: WorkItem }>(
    `SELECT i.data FROM item_former_identifiers f
     JOIN entities i ON i.collection='items' AND i.id=f.item_id
     WHERE f.workspace_id=$1 AND f.identifier=ANY($2::text[]) LIMIT 1`,
    [workspaceId, names],
  );
  return former.rows[0]?.data ?? null;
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
    const projects = await tx.query<{ id: string; workspace: string; key: string }>(
      `SELECT id, COALESCE(data->>'workspaceId','default') AS workspace, data->>'key' AS key
       FROM entities WHERE collection='projects'`,
    );
    const used = await tx.query<{
      workspace: string;
      project: string | null;
      prefix: string;
      items: number;
    }>(
      `SELECT COALESCE(data->>'workspaceId','default') AS workspace, data->>'projectId' AS project,
         upper(substring(data->>'identifier' from '^(.+)-[0-9]+$')) AS prefix, count(*)::integer AS items
       FROM entities WHERE collection='items' AND data->>'identifier' ~ '^.+-[0-9]+$'
       GROUP BY 1,2,3 ORDER BY 1,2,3`,
    );
    const byId = new Map(projects.rows.map((project) => [project.id, project]));
    const users = new Map<string, Set<string | null>>();
    const use = (workspace: string, prefix: string, project: string | null) => {
      const name = `${workspace}\n${prefix}`;
      users.set(name, (users.get(name) ?? new Set()).add(project));
    };
    for (const { id, workspace, key } of projects.rows) use(workspace, key.toUpperCase(), id);
    for (const { workspace, prefix, project } of used.rows) use(workspace, prefix, project);
    const recovered = new Map<string, string[]>();
    for (const { workspace, project: id, prefix, items } of used.rows) {
      const project = id ? byId.get(id) : undefined;
      if (!project || prefix === project.key.toUpperCase()) continue;
      if (prefix === inboxPrefix || users.get(`${workspace}\n${prefix}`)!.size > 1)
        console.warn(
          `Project ${project.key}: ${items} work item(s) still use the earlier key ${prefix}, which is also used elsewhere. ${prefix} was not recorded as a former key of ${project.key}.`,
        );
      else recovered.set(project.id, [...(recovered.get(project.id) ?? []), prefix]);
    }
    for (const [id, keys] of recovered)
      await tx.query(
        `UPDATE entities SET data=jsonb_set(data,'{formerKeys}',$2::jsonb)
         WHERE collection='projects' AND id=$1`,
        [id, JSON.stringify(keys)],
      );
  });
}

/**
 * Gives every item in the project its current key, keeps the numbers, and records the identifiers
 * they had. Item revisions stay as they are, because nothing an editor could overwrite has changed.
 *
 * Items whose new identifier belongs or belonged to another item are skipped and counted, so
 * callers can refuse the change. Old identifiers in `ambiguous` are not recorded.
 */
export async function applyProjectKey(
  db: Pick<Database, 'query'>,
  projectId: string,
  ambiguous: string[] = [],
): Promise<{ changed: number; skipped: number }> {
  const project = (
    await db.query<{ key: string; workspace: string }>(
      `SELECT data->>'key' AS key, COALESCE(data->>'workspaceId','default') AS workspace
       FROM entities WHERE collection='projects' AND id=$1`,
      [projectId],
    )
  ).rows[0]!;
  // `.` follows `-`, so this range is every identifier with the prefix, and can use the index.
  const withPrefix = (value: string) =>
    `upper(data->>'identifier') COLLATE "C" >= ${value}::text || '-'
     AND upper(data->>'identifier') COLLATE "C" < ${value}::text || '.'
     AND data->>'identifier' ~ '^.+-[0-9]+$'`;
  const number = `substring(data->>'identifier' from '([0-9]+)$')`;
  const prefix = `upper(substring(data->>'identifier' from '^(.+)-[0-9]+$'))`;
  const numbered = `collection='items' AND data->>'projectId'=$1 AND data->>'identifier' ~ '^.+-[0-9]+$'`;
  const pending = `${numbered} AND data->>'identifier' <> $2::text || '-' || ${number}`;
  const prefixes = (
    await db.query<{ prefix: string }>(
      `SELECT DISTINCT ${prefix} AS prefix FROM entities WHERE ${pending}`,
      [projectId, project.key],
    )
  ).rows.map((row) => row.prefix);
  if (!prefixes.length) return { changed: 0, skipped: 0 };
  // Both lists are normally empty, so the changes below stay plain statements over the project's
  // own items. Joining them into one statement is far slower without table statistics.
  const taken = (
    await db.query<{ number: string }>(
      `SELECT substring(data->>'identifier' from '([0-9]+)$')::numeric::text AS number FROM entities
       WHERE collection='items' AND COALESCE(data->>'workspaceId','default')=$1
         AND data->>'projectId' IS DISTINCT FROM $3::text AND ${withPrefix('$2')}
       UNION
       SELECT substring(f.identifier from '([0-9]+)$')::numeric::text
       FROM item_former_identifiers f
       LEFT JOIN entities i ON i.collection='items' AND i.id=f.item_id
         AND i.data->>'projectId'=$3::text
       WHERE f.workspace_id=$1 AND f.identifier >= $2::text || '-' AND f.identifier < $2::text || '.'
         AND substring(f.identifier from '([0-9]+)$')::numeric
           IS DISTINCT FROM substring(i.data->>'identifier' from '([0-9]+)$')::numeric
       UNION
       SELECT ${number}::numeric::text FROM entities
       WHERE collection='items' AND data->>'projectId'=$3::text
         AND data->>'identifier' ~ '^.+-[0-9]+$'
       GROUP BY 1 HAVING count(*)>1`,
      [project.workspace, project.key.toUpperCase(), projectId],
    )
  ).rows.map((row) => row.number);
  const held: string[] = [];
  for (const earlier of prefixes)
    held.push(
      ...(
        await db.query<{ identifier: string }>(
          `SELECT upper(data->>'identifier') AS identifier FROM entities
           WHERE collection='items' AND COALESCE(data->>'workspaceId','default')=$1
             AND data->>'projectId' IS DISTINCT FROM $2::text AND ${withPrefix('$3')}`,
          [project.workspace, projectId, earlier],
        )
      ).rows.map((row) => row.identifier),
    );
  const free = `NOT ${number}::numeric::text = ANY($3::text[])`;
  const skipped = taken.length
    ? (
        await db.query<{ count: number }>(
          `SELECT count(*)::integer AS count FROM entities WHERE ${pending} AND NOT (${free})`,
          [projectId, project.key, taken],
        )
      ).rows[0]!.count
    : 0;
  await db.query(
    `INSERT INTO item_former_identifiers(workspace_id,identifier,item_id,project_id)
     SELECT $4,upper(data->>'identifier'),id,$1 FROM entities
     WHERE ${pending} AND ${free} AND NOT upper(data->>'identifier') = ANY($5::text[])
     ON CONFLICT DO NOTHING`,
    [projectId, project.key, taken, project.workspace, [...held, ...ambiguous]],
  );
  const changed = await db.query<{ count: number }>(
    `WITH updated AS (
       UPDATE entities
       SET data=data || jsonb_build_object('identifier', $2::text || '-' || ${number})
       WHERE ${pending} AND ${free} RETURNING 1
     ) SELECT count(*)::integer AS count FROM updated`,
    [projectId, project.key, taken],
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
    // Nothing tells which item an old reference to a shared identifier meant.
    const shared = await tx.query<{ workspace: string; identifier: string }>(
      `SELECT COALESCE(data->>'workspaceId','default') AS workspace,
         upper(data->>'identifier') AS identifier
       FROM entities WHERE collection='items' GROUP BY 1,2 HAVING count(*)>1 ORDER BY 1,2`,
    );
    const ambiguous = new Map<string, string[]>();
    for (const { workspace, identifier } of shared.rows)
      ambiguous.set(workspace, [...(ambiguous.get(workspace) ?? []), identifier]);
    // Only projects with items to change, so a large installation starts as fast as a small one.
    // A project with the inbox's prefix keeps its items as they are until it gets another key.
    const used = await tx.query<{ project: string; prefix: string }>(
      `SELECT DISTINCT data->>'projectId' AS project,
         substring(data->>'identifier' from '^(.+)-[0-9]+$') AS prefix
       FROM entities WHERE collection='items' AND data->>'identifier' ~ '^.+-[0-9]+$'`,
    );
    const earlier = new Map<string, Set<string>>();
    for (const { project, prefix } of used.rows)
      earlier.set(project, (earlier.get(project) ?? new Set()).add(prefix));
    const projects = await tx.query<{ id: string; workspace: string; key: string }>(
      `SELECT id, COALESCE(data->>'workspaceId','default') AS workspace, data->>'key' AS key
       FROM entities WHERE collection='projects' ORDER BY id`,
    );
    const renamed = projects.rows.filter(
      ({ id, key }) =>
        key.toUpperCase() !== inboxPrefix &&
        [...(earlier.get(id) ?? [])].some((prefix) => prefix !== key),
    );
    // PGlite never collects statistics by itself, and without them each project reads every item.
    if (renamed.length) await tx.query('ANALYZE entities');
    for (const { id, workspace, key } of renamed) {
      const { changed, skipped } = await applyProjectKey(tx, id, ambiguous.get(workspace));
      if (changed) console.log(`Project ${key}: ${changed} work item(s) now use its current key.`);
      if (skipped)
        console.warn(
          `Project ${key}: ${skipped} work item(s) keep an earlier key, because their new identifier already belongs to another item.`,
        );
    }
    for (const [workspace, identifiers] of ambiguous) {
      // Not leading anywhere also keeps later items from getting the identifier.
      const unresolved = await tx.query<{ identifier: string }>(
        `INSERT INTO item_former_identifiers(workspace_id,identifier,item_id)
         SELECT $1,name,'' FROM unnest($2::text[]) AS name
         WHERE name ~ '^.+-[0-9]+$' AND NOT EXISTS (
           SELECT 1 FROM entities WHERE collection='items'
             AND COALESCE(data->>'workspaceId','default')=$1
             AND upper(data->>'identifier') COLLATE "C"=name
         ) ON CONFLICT DO NOTHING RETURNING identifier`,
        [workspace, identifiers],
      );
      if (unresolved.rows.length)
        console.warn(
          `Several work items had the same identifier, so it no longer leads to any of them: ${unresolved.rows.map((row) => row.identifier).join(', ')}.`,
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
