import { type Context } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  Harness,
  MemoryStorage,
  createRegistry,
  type HarnessInspection,
  type HarnessOptions,
  type Registry,
  type Storage,
  type ToolRegistration,
  type Conversation,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ErrorCode } from "@exodus/contracts";

export type StorageBackend =
  | { readonly kind: "memory" }
  | { readonly kind: "sqlite"; readonly path: string };

export type OpenHostOptions<Tool extends ToolRegistration = ToolRegistration> = {
  readonly storage: StorageBackend;
  readonly harness: Omit<HarnessOptions<Tool>, "registry">;
  readonly registry?: Registry;
  /** Override context; defaults to BACKGROUND_CONTEXT. */
  readonly context?: Context;
};

export type PiHost = {
  readonly harness: Awaited<ReturnType<typeof Harness.open>>;
  readonly registry: Registry;
  readonly storageKey: string;
  root(context?: Context): Promise<Conversation>;
  inspect(context?: Context): Promise<HarnessInspection>;
  waitForIdle(context?: Context): Promise<void>;
  close(context?: Context): Promise<void>;
};

/** In-process unique-writer registry: one open host per storage key. */
const openWriters = new Map<string, PiHost>();

function storageKeyOf(backend: StorageBackend): string {
  return backend.kind === "memory" ? `memory:${randomKey()}` : `sqlite:${backend.path}`;
}

function randomKey(): string {
  return `m-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function openStorage(backend: StorageBackend): Promise<Storage> {
  if (backend.kind === "memory") return new MemoryStorage();
  return openNodeSqliteStorage(backend.path);
}

/**
 * Open the Pi Harness as the sole writer for this storage key.
 * A second open for the same sqlite path is rejected (unique writer).
 */
export async function openPiHost<Tool extends ToolRegistration = ToolRegistration>(
  options: OpenHostOptions<Tool>,
): Promise<PiHost> {
  const key =
    options.storage.kind === "sqlite"
      ? `sqlite:${options.storage.path}`
      : storageKeyOf(options.storage);

  if (options.storage.kind === "sqlite" && openWriters.has(key)) {
    const err = new Error(`unique writer: storage already open (${key})`);
    (err as Error & { code: string }).code = ErrorCode.RUNTIME_INCOMPATIBLE;
    throw err;
  }

  const context = options.context ?? BACKGROUND_CONTEXT;
  const registry = options.registry ?? createRegistry();
  const storage = await openStorage(options.storage);
  const harness = await Harness.open(
    storage,
    { ...options.harness, registry },
    context,
  );

  const host: PiHost = {
    harness,
    registry,
    storageKey: key,
    async root(ctx = context) {
      return harness.root(ctx);
    },
    async inspect(ctx = context) {
      return harness.inspect(ctx);
    },
    async waitForIdle(ctx = context) {
      return harness.waitForIdle(ctx);
    },
    async close(ctx = context) {
      try {
        await harness.close(ctx);
      } finally {
        openWriters.delete(key);
      }
    },
  };

  if (options.storage.kind === "sqlite") {
    openWriters.set(key, host);
  }
  return host;
}

/**
 * Resume = reopen of the same sqlite path after the prior host released.
 * Caller must have closed (or process-exited) the previous writer.
 */
export async function resumePiHost<Tool extends ToolRegistration = ToolRegistration>(
  path: string,
  options: Omit<OpenHostOptions<Tool>, "storage">,
): Promise<PiHost> {
  return openPiHost({
    ...options,
    storage: { kind: "sqlite", path },
  });
}

/** Test/diag helper: whether this process currently holds the writer for a sqlite path. */
export function isWriterHeld(path: string): boolean {
  return openWriters.has(`sqlite:${path}`);
}

export { BACKGROUND_CONTEXT };
