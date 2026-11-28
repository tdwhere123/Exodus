import {
  EXODUS_PROJECT_FILE_NAME,
  type ExodusProjectFile,
  type ExodusProjectFileScript,
} from "@exodus/contracts/workspace";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { parseExodusProjectFile } from "@exodus/shared/exodusProjectFile";

import { useProjectFileQuery } from "~/domains/files/preview-core/state/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<ExodusProjectFileScript> = [];

export interface ExodusProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: ExodusProjectFile | null;
  scripts: ReadonlyArray<ExodusProjectFileScript>;
}

export function useExodusProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): ExodusProjectFileState {
  const query = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    EXODUS_PROJECT_FILE_NAME,
    cwd !== null,
  );
  const contents = query.data && !query.data.truncated ? query.data.contents : null;
  const isPending = query.isPending;
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
    } as const;
  }
  const file = parseExodusProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS } as const;
}

export function useExodusProjectFileScripts(
  environmentId: EnvironmentId,
  cwd: string | null,
): ReadonlyArray<ExodusProjectFileScript> {
  return useExodusProjectFileState(environmentId, cwd).scripts;
}
