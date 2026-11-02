import { ErrorCode } from "@exodus/contracts";
import { openProfile } from "./profile/open.js";
import { acquireWriteLock, type LockHolder } from "./lock/write-lock.js";
import { readGlobalStop, type GlobalStopDoc } from "./stop-state/global-stop.js";
import { openAuthChannel, type AuthChannelInfo } from "./local-auth/channel.js";
import { profilePaths } from "./profile/paths.js";
import { ensureCredentialsDir } from "./creds/vault.js";
import { openBizStore } from "./biz/open.js";
import { BizStore } from "./biz/store.js";
import { ViewHub } from "./biz/view/hub.js";
import {
  createGenerationCancelRegistry,
  type GenerationCancelRegistry,
} from "./biz/generation-cancel.js";

export type RuntimeHandle = {
  profileDir: string;
  holder: LockHolder;
  stopped: boolean;
  stopDoc?: GlobalStopDoc;
  /** True only when lock held and global stop is not active. */
  writable: boolean;
  /** Loopback auth channel — token must never reach Renderer. */
  auth: AuthChannelInfo;
  /** Independent biz SQLite + default agent; present when writable open succeeded. */
  biz: BizStore | null;
  /** View bridge for SSE; present with biz. */
  viewHub: ViewHub | null;
  /** In-process generation cancel registry (stop-reply ≠ global-stop). */
  generations: GenerationCancelRegistry;
  release: () => void;
};

export type StartRuntimeResult =
  | { ok: true; runtime: RuntimeHandle }
  | {
      ok: false;
      code:
        | typeof ErrorCode.VALIDATION
        | typeof ErrorCode.STORAGE_UNAVAILABLE
        | typeof ErrorCode.RUNTIME_INCOMPATIBLE
        | typeof ErrorCode.RESOURCE_LIMIT;
      detail: string;
      /** Set when lock acquisition failed; caller must not open storage for writes. */
      lockFailed?: boolean;
    };

/**
 * Cold-start order (design §21, extended for credentials channel + biz):
 * 1) open Profile (data version / integrity — never rebuild empty on damage)
 * 2) exclusive write lock + holder identity
 * 3) read global stop (must apply before any schedule restore / writable open)
 * 4) ensure credentials dir + local auth channel (token file mode 0600)
 * 5) when writable: openBizStore(profile/biz.sqlite) + ViewHub (ensureDefaultAgent inside open)
 *
 * TODO(pi-wire): optionally open Pi host + attach deliveryDeps / register abort on generations.
 */
export function startRuntime(explicitProfileDir?: string | null): StartRuntimeResult {
  const opened = openProfile(explicitProfileDir);
  if (!opened.ok) {
    return { ok: false, code: opened.code, detail: opened.detail };
  }

  const locked = acquireWriteLock(opened.paths.writeLock);
  if (!locked.ok) {
    return {
      ok: false,
      code: locked.code,
      detail: locked.detail,
      lockFailed: true,
    };
  }

  const stop = readGlobalStop(opened.paths.globalStop);
  const stopped = stop.stopped;
  const writable = !stopped;

  const paths = profilePaths(opened.profileDir);
  const credDir = ensureCredentialsDir(paths.credentialsDir);
  if (!credDir.ok) {
    locked.release();
    return { ok: false, code: credDir.code, detail: credDir.detail };
  }

  const auth = openAuthChannel(paths.localAuthToken);
  if (!auth.ok) {
    locked.release();
    return { ok: false, code: auth.code, detail: auth.detail };
  }

  let biz: BizStore | null = null;
  let viewHub: ViewHub | null = null;
  const generations = createGenerationCancelRegistry();

  if (writable) {
    const bizOpened = openBizStore(paths.bizDb);
    if (!bizOpened.ok) {
      locked.release();
      return { ok: false, code: bizOpened.code, detail: bizOpened.detail };
    }
    biz = bizOpened.store;
    viewHub = new ViewHub(biz);
  }

  const release = (): void => {
    generations.clear();
    if (biz) {
      try {
        biz.close();
      } catch {
        /* ignore */
      }
      biz = null;
      viewHub = null;
    }
    locked.release();
  };

  const runtime: RuntimeHandle = {
    profileDir: opened.profileDir,
    holder: locked.holder,
    stopped,
    writable,
    auth: auth.value,
    biz,
    viewHub,
    generations,
    release,
  };
  if (stopped) {
    runtime.stopDoc = stop.doc;
  }
  return { ok: true, runtime };
}
