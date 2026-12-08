import type * as Path from "effect/Path";

export const PENDING_ATTACHMENT_THREAD_SEGMENT = "pending";

/** Resolve candidate and root consistently before checking containment. */
export const isWithinRoot = (
  path: Pick<Path.Path, "relative" | "sep" | "isAbsolute">,
  candidate: string,
  root: string,
) => {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
};
