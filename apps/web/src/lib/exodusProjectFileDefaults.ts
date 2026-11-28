import {
  EXODUS_PROJECT_FILE_NAME,
  type ProjectReadFileResult,
  type ExodusProjectFile,
} from "@exodus/contracts/workspace";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { parseExodusProjectFile } from "@exodus/shared/exodusProjectFile";
import { executeAtomQuery } from "@exodus/client-runtime/transport/rpc";
import { AsyncResult } from "effect/reactivity";

import {
  getProjectFileQueryAtom,
  resolveProjectFileQueryData,
} from "~/domains/files/preview-core/state/projectFilesQueryState";
import { appAtomRegistry } from "~/rpc/atomRegistry";

function toExodusProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  result: ProjectReadFileResult | null,
): ExodusProjectFile | null {
  const data = resolveProjectFileQueryData(
    environmentId,
    workspaceRoot,
    EXODUS_PROJECT_FILE_NAME,
    result,
  );
  if (data === null || data.exists === false || data.truncated) return null;
  return parseExodusProjectFile(data.contents);
}

export async function readExodusProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): Promise<ExodusProjectFile | null> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    getProjectFileQueryAtom(environmentId, workspaceRoot, EXODUS_PROJECT_FILE_NAME),
    { reportDefect: false, reportFailure: false },
  );
  return toExodusProjectFile(
    environmentId,
    workspaceRoot,
    result._tag === "Success" ? result.value : null,
  );
}

/** The project's exodus.json from an earlier read, or `undefined` when none has loaded yet. */
export function peekExodusProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): ExodusProjectFile | null | undefined {
  const result = appAtomRegistry.get(
    getProjectFileQueryAtom(environmentId, workspaceRoot, EXODUS_PROJECT_FILE_NAME),
  );
  return AsyncResult.isSuccess(result)
    ? toExodusProjectFile(environmentId, workspaceRoot, result.value)
    : undefined;
}
