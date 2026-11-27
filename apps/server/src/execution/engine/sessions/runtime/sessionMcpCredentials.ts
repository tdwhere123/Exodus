import type { ProviderSessionManagerV2LayerOptions } from "./providerSessionTypes.ts";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import type { ProviderInstanceId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import type { ExecutionRunIdentity } from "@exodus/provider-core/server/mcpSession";
import { delegatedTaskWillWake } from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { PreparedMcpCredential } from "./providerSessionTypes.ts";

export const makeSessionMcpCredentials = Effect.fnUntraced(function* ({
  registry,
  mcpCredentials,
  mcpSessions,
  projectionStore,
  agentAccessSettings,
  options,
}: Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  "registry" | "mcpCredentials" | "mcpSessions" | "projectionStore" | "agentAccessSettings"
> & { readonly options: ProviderSessionManagerV2LayerOptions }) {
  /** ACP and OpenCode consume credentials during openSession; reserve them against revocation until publication. */
  const mcpCredentialReservations = new Map<string, number>();
  const adjustMcpReservation = (threadId: ThreadId, mcpCredentialId: string, delta: 1 | -1) => {
    const key = `${threadId}\0${mcpCredentialId}`;
    const next = (mcpCredentialReservations.get(key) ?? 0) + delta;
    if (next <= 0) mcpCredentialReservations.delete(key);
    else mcpCredentialReservations.set(key, next);
  };
  const reserveMcpCredential = (t: ThreadId, id: string) => adjustMcpReservation(t, id, 1);
  const dropMcpCredentialReservation = (t: ThreadId, id: string) => adjustMcpReservation(t, id, -1);
  const isMcpCredentialReserved = (threadId: ThreadId, mcpCredentialId: string) =>
    (mcpCredentialReservations.get(`${threadId}\0${mcpCredentialId}`) ?? 0) > 0;
  const mcpPrepareLock = yield* KeyedLock.make<ThreadId>();
  /** Serialize prepares per thread so concurrent rotations cannot revoke each other's credentials. */
  const prepareMcpSession = (
    threadId: ThreadId,
    providerInstanceId: ProviderInstanceId,
    execution?: ExecutionRunIdentity,
  ): Effect.Effect<PreparedMcpCredential> =>
    options.configureMcp === false
      ? mcpSessions
          .clear(threadId)
          .pipe(Effect.as<PreparedMcpCredential>({ mcpCredentialId: undefined, issued: false }))
      : mcpPrepareLock.withLock(
          threadId,
          Effect.gen(function* () {
            // Live providers build MCP clients once; reuse credentials across workspace handoffs.
            const { browser: browserToolsAvailable, device: deviceToolsAvailable } =
              yield* agentAccessSettings(threadId);
            const expectedCapabilities = new Map<ProviderMcpCredentialPort.McpCapability, boolean>([
              ["preview", browserToolsAvailable],
              ["device", deviceToolsAvailable],
            ]);
            const backgroundWait = yield* registry.get(providerInstanceId).pipe(
              Effect.flatMap((adapter) => adapter.getCapabilities()),
              Effect.map((adapter) => adapter.tools.supportsBackgroundWait === true),
              Effect.option,
            );
            // A failed capability read cannot tell that the live credential is wrong.
            if (Option.isSome(backgroundWait)) {
              expectedCapabilities.set("background-wait", backgroundWait.value);
            }
            const subagent = yield* projectionStore.getThread(threadId).pipe(
              Effect.map((thread) => thread.lineage.relationshipToParent === "subagent"),
              Effect.orElseSucceed(() => false),
            );
            const existing = yield* mcpSessions.read(threadId);
            if (existing !== undefined) {
              // Reserve before async validation so release cannot revoke between validation and reservation.
              reserveMcpCredential(threadId, existing.providerSessionId);
              // Interrupted validation must release the reservation before the caller learns of it.
              const reusable = yield* mcpCredentials
                .canReuse({
                  credential: existing,
                  threadId,
                  providerInstanceId,
                  execution,
                  expectedCapabilities,
                  subagent,
                })
                .pipe(
                  Effect.onInterrupt(() =>
                    Effect.sync(() =>
                      dropMcpCredentialReservation(threadId, existing.providerSessionId),
                    ),
                  ),
                );
              if (reusable) {
                return { mcpCredentialId: existing.providerSessionId, issued: false };
              }
              dropMcpCredentialReservation(threadId, existing.providerSessionId);
            }
            yield* mcpCredentials.revokeThread(threadId);
            const config = yield* mcpCredentials.issue({
              threadId,
              providerInstanceId,
              browserToolsAvailable,
              capabilities: new Set(
                Array.from(expectedCapabilities).flatMap(([capability, allowed]) =>
                  allowed ? [capability] : [],
                ),
              ),
              subagent,
              ...(execution === undefined ? {} : { execution }),
            });
            yield* mcpSessions.set({
              ...config,
              hasPendingWake: projectionStore
                .getThreadRecords(threadId, ["runs", "subagents"])
                .pipe(
                  Effect.map(delegatedTaskWillWake),
                  Effect.orElseSucceed(() => false),
                ),
            });
            reserveMcpCredential(threadId, config.providerSessionId);
            return { mcpCredentialId: config.providerSessionId, issued: true };
          }),
        );
  const clearMcpSession = (threadId: ThreadId, mcpCredentialId?: string) =>
    mcpCredentialId === undefined
      ? mcpCredentials.revokeThread(threadId).pipe(Effect.tap(() => mcpSessions.clear(threadId)))
      : mcpCredentials.revokeProviderSession(mcpCredentialId).pipe(
          Effect.tap(() =>
            Effect.gen(function* () {
              if ((yield* mcpSessions.read(threadId))?.providerSessionId === mcpCredentialId) {
                yield* mcpSessions.clear(threadId);
              }
            }),
          ),
        );

  return {
    dropMcpCredentialReservation,
    isMcpCredentialReserved,
    prepareMcpSession,
    clearMcpSession,
  };
});
