import { existsSync } from "node:fs";
import { ErrorCode } from "@exodus/contracts";
import { PROFILE_DATA_VERSION } from "../profile/data-version.js";
import { openProfile } from "../profile/open.js";
import { resolveProfileDir } from "../profile/resolve.js";
import { profilePaths } from "../profile/paths.js";
import { inspectWriteLock } from "../lock/write-lock.js";
import { readGlobalStop } from "../stop-state/global-stop.js";

export type DoctorItem = {
  id: string;
  ok: boolean;
  detail: string;
  code?: string;
};

export type DoctorReport = {
  ok: boolean;
  items: DoctorItem[];
};

const REQUIRED_NODE_MAJOR = 22;
const REQUIRED_NODE_MINOR = 19;

function checkNodeVersion(): DoctorItem {
  const [majS, minS] = process.versions.node.split(".");
  const maj = Number(majS);
  const min = Number(minS);
  const ok =
    Number.isFinite(maj) &&
    Number.isFinite(min) &&
    (maj > REQUIRED_NODE_MAJOR || (maj === REQUIRED_NODE_MAJOR && min >= REQUIRED_NODE_MINOR));
  if (ok) {
    return {
      id: "node-version",
      ok: true,
      detail: `node ${process.versions.node} satisfies >=${REQUIRED_NODE_MAJOR}.${REQUIRED_NODE_MINOR}`,
    };
  }
  return {
    id: "node-version",
    ok: false,
    detail: `node ${process.versions.node} below required >=${REQUIRED_NODE_MAJOR}.${REQUIRED_NODE_MINOR}`,
    code: ErrorCode.RUNTIME_INCOMPATIBLE,
  };
}

function checkProfilePath(explicit?: string | null): DoctorItem {
  const resolved = resolveProfileDir(explicit);
  if (!resolved.ok) {
    return {
      id: "profile-path",
      ok: false,
      detail: resolved.detail,
      code: resolved.code,
    };
  }
  return {
    id: "profile-path",
    ok: true,
    detail: `profile dir exists: ${resolved.profileDir}`,
  };
}

function checkDataVersion(explicit?: string | null): DoctorItem {
  const opened = openProfile(explicit);
  if (!opened.ok) {
    return {
      id: "data-version",
      ok: false,
      detail: opened.detail,
      code: opened.code,
    };
  }
  return {
    id: "data-version",
    ok: true,
    detail: `data-version ok (kind=${opened.dataVersion.kind} version=${opened.dataVersion.version}; runtime expects ${PROFILE_DATA_VERSION})`,
  };
}

function checkLock(explicit?: string | null): DoctorItem {
  const resolved = resolveProfileDir(explicit);
  if (!resolved.ok) {
    return {
      id: "write-lock",
      ok: false,
      detail: `skip lock inspect: ${resolved.detail}`,
      code: resolved.code,
    };
  }
  const paths = profilePaths(resolved.profileDir);
  const info = inspectWriteLock(paths.writeLock);
  if (!info.present) {
    return { id: "write-lock", ok: true, detail: "no write lock file present" };
  }
  if (!info.holder) {
    return {
      id: "write-lock",
      ok: false,
      detail: "lock file present but holder identity unreadable",
      code: ErrorCode.STORAGE_UNAVAILABLE,
    };
  }
  if (info.alive) {
    return {
      id: "write-lock",
      ok: true,
      detail: `lock held by live pid ${info.holder.pid} started ${info.holder.startedAt}`,
    };
  }
  return {
    id: "write-lock",
    ok: true,
    detail: `stale lock file for dead pid ${info.holder.pid} (will be reclaimed on next acquire)`,
  };
}

function checkStopFlag(explicit?: string | null): DoctorItem {
  const resolved = resolveProfileDir(explicit);
  if (!resolved.ok) {
    return {
      id: "global-stop",
      ok: false,
      detail: `skip stop inspect: ${resolved.detail}`,
      code: resolved.code,
    };
  }
  const paths = profilePaths(resolved.profileDir);
  const stop = readGlobalStop(paths.globalStop);
  if (!stop.stopped) {
    const present = existsSync(paths.globalStop);
    return {
      id: "global-stop",
      ok: true,
      detail: present ? "stop file absent-or-cleared (not stopped)" : "not stopped",
    };
  }
  return {
    id: "global-stop",
    ok: true,
    detail: `STOPPED at ${stop.doc.at}: ${stop.doc.reason}`,
  };
}

/** Real probes only — never echo a blanket OK without checking. */
export function runDoctor(explicitProfileDir?: string | null): DoctorReport {
  const items: DoctorItem[] = [
    checkNodeVersion(),
    checkProfilePath(explicitProfileDir),
    checkDataVersion(explicitProfileDir),
    checkLock(explicitProfileDir),
    checkStopFlag(explicitProfileDir),
  ];
  return { ok: items.every((i) => i.ok), items };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = report.items.map((i) => {
    const flag = i.ok ? "ok" : "FAIL";
    const code = i.code ? ` [${i.code}]` : "";
    return `${flag}  ${i.id}${code}: ${i.detail}`;
  });
  lines.push(report.ok ? "doctor: PASS" : "doctor: FAIL");
  return `${lines.join("\n")}\n`;
}
