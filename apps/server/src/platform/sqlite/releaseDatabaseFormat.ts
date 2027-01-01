// @effect-diagnostics nodeBuiltinImport:off - synchronous desktop/CLI preflight before any writer opens.
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

export const RELEASE_APPLICATION_ID = 0x45583032; // "EX02" in SQLite's reserved application_id header.
export const releaseMigrationManifest = [
  [1, "ExodusV010ExecutionTimeline"],
  [2, "WorkLocationPolicy"],
  [3, "RetireProviderTitleEffects"],
  [4, "ProjectAccessRequestDirectory"],
  [5, "NativeThreadWorkspace"],
  [6, "RoomSnapshotIndexes"],
  [7, "UsageLedgerJournal"],
  [8, "RoomAttachmentSources"],
  [9, "RoomInvitations"],
  [10, "WorkbenchTrash"],
  [11, "RoomRecordOnly"],
  [12, "ObservationCollectionStatus"],
  [13, "PublicFeedGrants"],
  [14, "MatterWorkRequests"],
  [15, "MatterCollaboration"],
  [16, "MainSegmentMatter"],
  [17, "ObservationEventReads"],
  [18, "WorkflowStartReceipts"],
  [19, "HandoffAdmission"],
  [20, "MainContextTransfer"],
  [21, "RetireReservePortraits"],
  [22, "MatterMainManager"],
  [23, "MainNextMatterFocus"],
  [24, "UserProfile"],
  [25, "ObservationClaimClock"],
  [26, "FormalDeliveryText"],
  [27, "PairingCredentialDigest"],
  [28, "PersonalReadFolders"],
  [29, "ReviewedWorkflowRemoteScope"],
  [30, "FileTaskReviews"],
] as const;
export const differentProfileMessage =
  "This is not a compatible Exodus release database. Start with a new Exodus profile, or open the original profile with its matching build. No migration or reset was attempted.";

interface HistoryRow {
  readonly id: number;
  readonly name: string;
}
export function releaseHistoryConflicts(
  rows: ReadonlyArray<HistoryRow>,
  manifest: ReadonlyArray<readonly [number, string]> = releaseMigrationManifest,
): string[] {
  return rows.flatMap(({ id, name }, index) =>
    manifest[index]?.[0] === id && manifest[index]?.[1] === name ? [] : [`${id}_${name}`],
  );
}

// Reading the header, unlike opening an unknown WAL database with SQLite, cannot create or
// clean up sidecars. A zero-byte/missing main file with sidecars is not a fresh profile.
export function inspectDatabaseFormat(path: string): "new" | "release" | "unrecognized" {
  let fd: number | undefined;
  try {
    fd = NodeFS.openSync(path, "r");
    const bytes = Buffer.alloc(100);
    const size = NodeFS.readSync(fd, bytes, 0, bytes.length, 0);
    if (size > 0)
      return size === 100 &&
        bytes.toString("latin1", 0, 16) === "SQLite format 3\0" &&
        bytes.readUInt32BE(68) === RELEASE_APPLICATION_ID
        ? "release"
        : "unrecognized";
  } catch (cause) {
    if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT")) throw cause;
  } finally {
    if (fd !== undefined) NodeFS.closeSync(fd);
  }
  return ["-wal", "-shm", "-journal"].some((suffix) => NodeFS.existsSync(path + suffix))
    ? "unrecognized"
    : "new";
}

// On a checkpointed WAL database a normal read-only handle may still create -wal and -shm.
// Only open the main file as immutable when there are no journal bytes to consult.
// A nonempty WAL may contain the only committed copy of the release ledger.
export function readReleaseDatabase(path: string): NodeSqlite.DatabaseSync {
  const pending = ["-wal", "-journal"].some(
    (suffix) => (NodeFS.statSync(path + suffix, { throwIfNoEntry: false })?.size ?? 0) > 0,
  );
  if (pending) return new NodeSqlite.DatabaseSync(path, { readOnly: true });
  const uri = NodeURL.pathToFileURL(path);
  uri.search = "?mode=ro&immutable=1";
  return new NodeSqlite.DatabaseSync(uri.href, { readOnly: true });
}

export function profileDatabaseIncompatibility(
  path: string,
  requireInitialized = false,
): string | undefined {
  let db: NodeSqlite.DatabaseSync | undefined;
  try {
    const kind = inspectDatabaseFormat(path);
    if (kind === "new") return requireInitialized ? differentProfileMessage : undefined;
    if (kind !== "release") return differentProfileMessage;
    db = readReleaseDatabase(path);
    const tables = db
      .prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'")
      .all();
    if (tables.length === 0 && !requireInitialized) return undefined; // Interrupted before initial transaction.
    if (!tables.some((row) => row.name === "effect_sql_migrations")) return differentProfileMessage;
    const rows = db
      .prepare("SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id")
      .all()
      .map((row) => ({ id: Number(row.id), name: String(row.name) }));
    if (!rows.length) return differentProfileMessage;
    const conflicts = releaseHistoryConflicts(rows);
    if (conflicts.length)
      return differentProfileMessage + " Unrecognized migration: " + conflicts.join(", ") + ".";
  } catch {
    return `Could not read the Exodus database at ${path}; it may be damaged or unavailable. No migration or reset was attempted.`;
  } finally {
    db?.close();
  }
  return undefined;
}
