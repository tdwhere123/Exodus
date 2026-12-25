import { WorkerPoolContext, useWorkerPool } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import DiffsWorker from "@pierre/diffs/worker/worker.js?worker";
import * as Schema from "effect/Schema";
import { T } from "gt-react";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { DIFF_THEME_NAMES } from "./diffRendering";
import { PREFERRED_HIGHLIGHTER } from "./syntaxHighlighting";

class DiffWorkerError extends Schema.TaggedError<DiffWorkerError>()("DiffWorkerError", {
  themeName: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Could not create the diff worker for theme ${this.themeName}.`;
  }
}

const MAX_DIFF_WORKERS = 2;
const DIFF_WORKER_IDLE_TTL_MS = 30_000;

function resolveDiffWorkerPoolSize() {
  const cores =
    typeof navigator === "undefined" ? 4 : Math.max(1, navigator.hardwareConcurrency || 4);
  return Math.max(1, Math.min(MAX_DIFF_WORKERS, Math.floor(cores / 2)));
}

type Appearance = "light" | "dark";
interface SharedPool {
  readonly pool: WorkerPoolManager;
  consumers: number;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
}

let sharedPool: SharedPool | undefined;

function createDiffWorkerPool(): SharedPool {
  const themeName = `${DIFF_THEME_NAMES.light}/${DIFF_THEME_NAMES.dark}`;
  const pool = new WorkerPoolManager(
    {
      workerFactory: () => {
        try {
          return new DiffsWorker();
        } catch (cause) {
          throw new DiffWorkerError({ themeName, cause });
        }
      },
      poolSize: resolveDiffWorkerPoolSize(),
      totalASTLRUCacheSize: 240,
    },
    {
      theme: DIFF_THEME_NAMES,
      preferredHighlighter: PREFERRED_HIGHLIGHTER,
      tokenizeMaxLineLength: 1_000,
      useTokenTransformer: true,
    },
  );
  return {
    pool,
    consumers: 0,
    idleTimer: undefined,
  };
}

function acquireDiffWorkerPool() {
  const entry = (sharedPool ??= createDiffWorkerPool());
  clearTimeout(entry.idleTimer);
  entry.idleTimer = undefined;
  entry.consumers += 1;
  return entry;
}

// Plain-text views do not queue a highlight task that could retry a blank first render.
function DiffWorkerReady({ children }: { children?: ReactNode }) {
  const ready = useDiffWorkerPoolReady(useWorkerPool());
  return ready ? (
    children
  ) : (
    <div
      role="status"
      className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs text-(color:--ex-text-muted)"
    >
      <T>Loading code...</T>
    </div>
  );
}

function useDiffWorkerPoolReady(workerPool: WorkerPoolManager | undefined) {
  const [readyPool, setReadyPool] = useState<WorkerPoolManager>();
  const ready = workerPool
    ? readyPool === workerPool || workerPool.isInitialized() || !workerPool.isWorkingPool()
    : typeof window === "undefined";

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- initializes the diff worker pool and marks it ready when its async startup settles
  useEffect(() => {
    if (ready || !workerPool) return;

    let mounted = true;
    const finish = () => {
      if (mounted) setReadyPool(workerPool);
    };
    void workerPool.initialize().then(finish, finish);
    return () => {
      mounted = false;
    };
  }, [ready, workerPool]);

  return ready;
}

function subscribeSharedWorkerPool(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const entry = acquireDiffWorkerPool();
  onStoreChange();
  return () => {
    entry.consumers -= 1;
    if (entry.consumers !== 0) return;
    entry.idleTimer = setTimeout(() => {
      if (sharedPool !== entry || entry.consumers !== 0) return;
      entry.pool.terminate();
      sharedPool = undefined;
    }, DIFF_WORKER_IDLE_TTL_MS);
  };
}

const getSharedWorkerPool = () => sharedPool?.pool;
const getServerWorkerPool = () => undefined;

function useDiffWorkerPool() {
  return useSyncExternalStore(subscribeSharedWorkerPool, getSharedWorkerPool, getServerWorkerPool);
}

export function DiffWorkerPoolProvider({
  children,
}: {
  children?: ReactNode;
  appearance?: Appearance | undefined;
}) {
  const workerPool = useDiffWorkerPool();

  return (
    <WorkerPoolContext value={workerPool}>
      <DiffWorkerReady>{children}</DiffWorkerReady>
    </WorkerPoolContext>
  );
}
