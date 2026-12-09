import { NonNegativeInt } from "@exodus/contracts/protocol/identity";
import type { ProjectWriteFileInput } from "@exodus/contracts/workspace";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

const encoder = new TextEncoder();

function snapshot(contents: string, generation: number) {
  const bytes = encoder.encode(contents);
  return {
    contents,
    byteSize: NonNegativeInt.make(bytes.byteLength),
    digest: bytesToHex(sha256(bytes)),
    mtimeNs: String(generation),
  };
}

/** One in-memory working copy, shared by the Files and Preview surfaces. */
export function createSpecimenFileDisk() {
  const writes = new Map<string, ReturnType<typeof snapshot>>();
  let generation = 0;
  const read = (path: string, initialContents: string) =>
    writes.get(path) ?? snapshot(initialContents, 0);
  const replace = (path: string, contents: string) => {
    const next = snapshot(contents, ++generation);
    writes.set(path, next);
    return next;
  };
  return {
    contents: (path: string) => writes.get(path)?.contents,
    read,
    replace,
    write(input: ProjectWriteFileInput, initialContents: string) {
      const current = read(input.relativePath, initialContents);
      if (
        input.expectedAbsent ||
        input.expectedDigest !== current.digest ||
        input.expectedMtimeNs !== current.mtimeNs
      ) {
        throw Object.assign(new Error("Specimen file changed since it was read"), {
          failure: "file_conflict",
        });
      }
      return replace(input.relativePath, input.contents);
    },
  };
}
