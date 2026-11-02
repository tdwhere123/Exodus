import path from "node:path";

/** On-disk layout under a Profile root (minimal: version + lock + stop). */
export const PROFILE_LAYOUT = {
  dataVersion: "data-version.json",
  writeLock: "runtime.write.lock",
  globalStop: "global-stop.json",
} as const;

export function profilePaths(profileDir: string) {
  const root = path.resolve(profileDir);
  return {
    root,
    dataVersion: path.join(root, PROFILE_LAYOUT.dataVersion),
    writeLock: path.join(root, PROFILE_LAYOUT.writeLock),
    globalStop: path.join(root, PROFILE_LAYOUT.globalStop),
  };
}
