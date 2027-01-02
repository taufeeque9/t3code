/**
 * The fork released one migration of its own at ID 50, so installed databases record every upstream
 * migration from 50 onward one ID later. `Migrations.ts` keeps upstream's numbers and converts here.
 */
const FORK_MIGRATION_ID = 50;

export const forkMigrationId = (upstreamId: number) =>
  upstreamId < FORK_MIGRATION_ID ? upstreamId : upstreamId + 1;

export const forkMigrationIdSet = (upstreamIds: ReadonlyArray<number>) =>
  new Set(upstreamIds.map(forkMigrationId));

/** Entries under upstream's IDs again, for the checks upstream writes against its own numbers. */
export const byUpstreamId = (entries: ReadonlyArray<readonly [id: number, ...rest: unknown[]]>) =>
  entries.map(([id]) => [id > FORK_MIGRATION_ID ? id - 1 : id] as const);

/** Upstream's table under the IDs databases record, with the fork's retired migration in place. */
export const forkMigrationEntries = <const Entry extends readonly [number, string, unknown]>(
  upstream: ReadonlyArray<Entry>,
) => [
  ...upstream
    .filter(([id]) => id < FORK_MIGRATION_ID)
    .map(([id, name, load]): readonly [number, Entry[1], Entry[2]] => [id, name, load]),
  [
    FORK_MIGRATION_ID,
    "ProjectionThreadSearchUnits",
    () => import("./Migrations/050_ProjectionThreadSearchUnits.ts"),
  ] as const,
  ...upstream
    .filter(([id]) => id >= FORK_MIGRATION_ID)
    .map(([id, name, load]): readonly [number, Entry[1], Entry[2]] => [id + 1, name, load]),
];
