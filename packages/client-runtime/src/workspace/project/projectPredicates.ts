import { normalizeProjectPathForComparison } from "@exodus/shared/path";

export function findProjectByPath<T extends { workspaceRoot?: string; cwd?: string }>(
  projects: ReadonlyArray<T>,
  candidatePath: string,
): T | undefined {
  const normalizedCandidate = normalizeProjectPathForComparison(candidatePath);
  if (normalizedCandidate.length === 0) {
    return undefined;
  }
  return projects.find((project) => {
    const cwd = project.workspaceRoot ?? project.cwd;
    return cwd ? normalizeProjectPathForComparison(cwd) === normalizedCandidate : false;
  });
}

export function isScratchProject(
  project: { readonly workspaceRoot: string; readonly isScratch?: true },
  scratchWorkspaceRoot: string | null | undefined,
): boolean {
  return (
    project.isScratch === true ||
    (scratchWorkspaceRoot != null &&
      findProjectByPath([project], scratchWorkspaceRoot) !== undefined)
  );
}
