/**
 * In-process cancel handles for the current logical-session generation.
 * Stop-reply uses this registry (and optional Pi abort hook) — never global-stop.json.
 *
 * TODO(pi-wire): when outbox delivery opens a live Pi conversation generation,
 * register(logicalSessionId, () => conversation.abort(ctx)) so HTTP stop reaches Pi.
 */

export type CancelGenerationResult = {
  ok: true;
  logicalSessionId: string;
  cancelled: boolean;
  detail: string;
};

export type GenerationCancelRegistry = {
  register(logicalSessionId: string, cancel: () => void | Promise<void>): void;
  unregister(logicalSessionId: string): void;
  has(logicalSessionId: string): boolean;
  cancel(logicalSessionId: string): Promise<CancelGenerationResult>;
  clear(): void;
};

export function createGenerationCancelRegistry(): GenerationCancelRegistry {
  const handles = new Map<string, () => void | Promise<void>>();

  return {
    register(logicalSessionId, cancel) {
      const id = logicalSessionId.trim();
      if (!id) return;
      handles.set(id, cancel);
    },
    unregister(logicalSessionId) {
      handles.delete(logicalSessionId.trim());
    },
    has(logicalSessionId) {
      return handles.has(logicalSessionId.trim());
    },
    async cancel(logicalSessionId) {
      const id = logicalSessionId.trim();
      if (!id) {
        return {
          ok: true,
          logicalSessionId: id,
          cancelled: false,
          detail: "logicalSessionId required",
        };
      }
      const fn = handles.get(id);
      if (!fn) {
        return {
          ok: true,
          logicalSessionId: id,
          cancelled: false,
          detail: "no active generation",
        };
      }
      try {
        await fn();
      } catch (err) {
        handles.delete(id);
        return {
          ok: true,
          logicalSessionId: id,
          cancelled: false,
          detail: `cancel failed: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      handles.delete(id);
      return {
        ok: true,
        logicalSessionId: id,
        cancelled: true,
        detail: "generation cancelled",
      };
    },
    clear() {
      handles.clear();
    },
  };
}
