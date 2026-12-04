export const SelfWriteOrigins = ["user", "bot", "managed"] as const;
export type SelfWriteOrigin = (typeof SelfWriteOrigins)[number];

export interface SelfWrite {
  readonly cwd: string;
  readonly relativePath: string;
  readonly digest: string;
  readonly mtimeNs: string;
  readonly byteSize: number;
  readonly origin: SelfWriteOrigin;
  readonly atMs: number;
}

const writes: SelfWrite[] = [];
const limit = 256;

/** Process-local record so a later file observer can tell our writes from outside ones. */
export const noteSelfWrite = (write: SelfWrite): void => {
  writes.push(write);
  if (writes.length > limit) writes.splice(0, writes.length - limit);
};

export const selfWritesSince = (atMs: number): readonly SelfWrite[] =>
  writes.filter((write) => write.atMs >= atMs);
