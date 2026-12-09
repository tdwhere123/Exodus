// How a case- and normalization-insensitive volume such as default APFS compares names.
export const foldCase = (file: string) => file.normalize("NFC").toLowerCase();

/** Every folder that holds one of `paths`, including the root as "". */
export function parentDirectories(paths: Iterable<string>): Set<string> {
  const directories = new Set([""]);
  for (const entryPath of paths) {
    for (let slash = entryPath.lastIndexOf("/"); slash > 0;) {
      const directory = entryPath.slice(0, slash);
      if (directories.has(directory)) break;
      directories.add(directory);
      slash = directory.lastIndexOf("/");
    }
  }
  return directories;
}
