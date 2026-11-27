import {
  threadRuntimeCanArchive,
  type ThreadRuntimeSummary,
} from "@exodus/client-runtime/execution";

export function threadCanArchive(runtime: ThreadRuntimeSummary | null | undefined): boolean {
  return threadRuntimeCanArchive(runtime);
}
