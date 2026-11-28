import { WorkerPoolContext, useWorkerPool } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import DiffsWorker from "@pierre/diffs/worker/worker.js?worker";
import * as Schema from "effect/Schema";
import { T } from "gt-react";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";

class DiffWorkerError extends Schema.TaggedError<DiffWorkerError>()("DiffWorkerError", {
  themeName: Schema.Literals(["pierre-dark", "t3-light"]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Could not create the diff worker for theme ${this.themeName}.`;
  }
}

const DIFF_WORKER_IDLE_TTL_MS = 30_000;
function resolveDiffWorkerPoolSize() {
  const cores =
    typeof navigator === "undefined" ? 4 : Math.max(1, navigator.hardwareConcurrency || 4);
  return Math.max(2, Math.min(6, Math.floor(cores / 2)));
}
type Appearance = "light" | "dark";
interface SharedPool {
  readonly pool: WorkerPoolManager;
  consumers: number;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
}
const pools: Partial<Record<Appearance, SharedPool>> = {};

function createDiffWorkerPool(appearance: Appearance): SharedPool {
  const themeName = resolveDiffThemeName(appearance);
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
      theme: themeName,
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

function acquireDiffWorkerPool(appearance: Appearance) {
  const entry = (pools[appearance] ??= createDiffWorkerPool(appearance));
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
      className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs text-muted-foreground"
    >
      <T>Loading code...</T>
    </div>
  );
}

export function useDiffWorkerPoolReady(workerPool: WorkerPoolManager | undefined) {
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

function subscribeSharedWorkerPool(appearance: Appearance) {
  return (onStoreChange: () => void) => {
    if (typeof window === "undefined") return () => {};
    const entry = acquireDiffWorkerPool(appearance);
    onStoreChange();
    return () => {
      entry.consumers -= 1;
      if (entry.consumers !== 0) return;
      entry.idleTimer = setTimeout(() => {
        entry.pool.terminate();
        delete pools[appearance];
      }, DIFF_WORKER_IDLE_TTL_MS);
    };
  };
}

const subscribePool = {
  light: subscribeSharedWorkerPool("light"),
  dark: subscribeSharedWorkerPool("dark"),
};
const subscribeToNothing = () => () => {};
const serverAppearance = () => "light" as const;

function subscribeAppearance(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

export function useDiffWorkerPool(requestedAppearance?: Appearance) {
  const appearance = useSyncExternalStore(
    requestedAppearance ? subscribeToNothing : subscribeAppearance,
    () =>
      requestedAppearance ??
      (document.documentElement.classList.contains("dark") ? "dark" : "light"),
    serverAppearance,
  );
  return useSyncExternalStore(
    subscribePool[appearance],
    () => pools[appearance]?.pool,
    () => undefined,
  );
}

export function DiffWorkerPoolProvider({
  children,
  appearance,
}: {
  children?: ReactNode;
  appearance?: Appearance | undefined;
}) {
  const workerPool = useDiffWorkerPool(appearance);

  return (
    <WorkerPoolContext value={workerPool}>
      <DiffWorkerReady>{children}</DiffWorkerReady>
    </WorkerPoolContext>
  );
}
