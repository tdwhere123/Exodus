import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
  type FauxProviderHandle,
} from "@earendil-works/pi-ai/providers/faux";
import { Type } from "@earendil-works/pi-ai";
import type { DeliveryConversation, DeliveryDeps } from "../biz/types.js";
import type { GenerationCancelRegistry } from "../biz/generation-cancel.js";
import type { BizStore } from "../biz/store.js";
import { BACKGROUND_CONTEXT, openPiHost, type PiHost } from "./host.js";
import { basePromptExtension, buildRegistry, defineExtension, defineTool } from "./extensions.js";
import { piDeliveryDepsFromHarness } from "./delivery-deps.js";
import { getProviderSecret } from "../creds/vault.js";

export type ProfilePiWire = {
  host: PiHost;
  deliveryDeps: DeliveryDeps;
  /**
   * Ensure session_map for a logical session by creating/binding a Pi conversation.
   * Idempotent when map already exists.
   */
  ensureLogicalSession: (
    store: BizStore,
    logicalSessionId: string,
    roomId?: string | null,
  ) => Promise<{ logicalSessionId: string; piConversationId: string }>;
  close: () => Promise<void>;
};

export type OpenProfilePiWireOptions = {
  piDbPath: string;
  generations: GenerationCancelRegistry;
  /**
   * Testable path only: `1` = quick faux ack; `hang` = hang-tool generation for stop probes.
   * Production (unset): open host with empty models catalog — submit fails explicitly without keys.
   */
  fauxMode?: "1" | "hang" | null;
  /** Default model ref like `provider/modelId` when configuring new conversations. */
  defaultModelRef?: string;
  /** Vault path for provider secrets — required to submit when not in faux mode. */
  credentialsVault?: string;
};

function parseModelRef(ref: string): { provider: string; modelId: string } {
  const trimmed = ref.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash === trimmed.length - 1) {
    return { provider: "anthropic", modelId: trimmed || "claude-sonnet-4" };
  }
  return { provider: trimmed.slice(0, slash), modelId: trimmed.slice(slash + 1) };
}

function hangExtension() {
  const hang = defineTool({
    name: "hang_tool",
    description: "hang until aborted (stop-reply probe)",
    parameters: Type.Object({}),
    replay: "unsafe",
    execute: async (_args, _api, toolCtx) => {
      await new Promise<never>((_, reject) => {
        const signal = toolCtx.abortSignal;
        const fail = () =>
          reject(Object.assign(new Error("tool aborted"), { name: "AbortError" }));
        if (!signal) return;
        if (signal.aborted) return fail();
        signal.addEventListener("abort", fail, { once: true });
      });
      return { output: [{ type: "text", text: "should-not" }] };
    },
  });
  return defineExtension({ name: "exodus.hang", tools: [hang] });
}

/**
 * Open Pi host for a writable profile and build deliveryDeps (007/052 authority).
 * Does not invent a second execution kernel — reuses openPiHost + piDeliveryDepsFromHarness.
 */
export async function openProfilePiWire(
  options: OpenProfilePiWireOptions,
): Promise<ProfilePiWire> {
  const fauxMode = options.fauxMode ?? null;
  let faux: FauxProviderHandle | null = null;
  const models = createModels();
  const extensions = [basePromptExtension()];

  if (fauxMode === "1" || fauxMode === "hang") {
    faux = fauxProvider({
      models: [
        { id: "faux-1", name: "faux-1" },
        { id: "faux-2", name: "faux-2" },
      ],
    });
    if (fauxMode === "hang") {
      extensions.push(hangExtension());
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall("hang_tool", {}, { id: "h1" })], {
          stopReason: "toolUse",
        }),
      ]);
    } else {
      faux.setResponses([
        fauxAssistantMessage("ack"),
        fauxAssistantMessage("ack-2"),
        fauxAssistantMessage("ack-3"),
        fauxAssistantMessage("ack-4"),
        fauxAssistantMessage("ack-5"),
        fauxAssistantMessage("ack-6"),
        fauxAssistantMessage("ack-7"),
        fauxAssistantMessage("ack-8"),
      ]);
    }
    models.setProvider(faux.provider);
  }

  const registry = buildRegistry(extensions);
  const host = await openPiHost({
    storage: { kind: "sqlite", path: options.piDbPath },
    registry,
    harness: { models },
  });

  const rawDeps = piDeliveryDepsFromHarness(
    host.harness,
    BACKGROUND_CONTEXT,
    undefined,
    options.generations,
  );

  const defaultModel =
    fauxMode != null
      ? { provider: "faux", modelId: "faux-1" }
      : parseModelRef(options.defaultModelRef ?? "anthropic/claude-sonnet-4");

  // Without faux/test keys: refuse to claim Pi submit success when vault has no apiKey.
  // exactOptionalPropertyTypes: omit abort when absent; never assign abort: undefined.
  const deliveryDeps: DeliveryDeps =
    fauxMode != null || !options.credentialsVault
      ? rawDeps
      : {
          ...rawDeps,
          async getConversation(piConversationId: string) {
            const conversation = await rawDeps.getConversation(piConversationId);
            if (!conversation) return undefined;
            const wrapped: DeliveryConversation = {
              id: conversation.id,
              async submit(input: unknown, context: unknown) {
                const secret = getProviderSecret(
                  options.credentialsVault!,
                  defaultModel.provider,
                );
                if (!secret.ok) {
                  throw new Error(`vault-unreadable: ${secret.detail}`);
                }
                if (!secret.value?.apiKey) {
                  throw new Error(
                    `missing-provider-secret: no credentials for provider=${defaultModel.provider}`,
                  );
                }
                return conversation.submit(input, context);
              },
            };
            if (conversation.abort) {
              wrapped.abort = conversation.abort;
            }
            return wrapped;
          },
        };

  async function ensureLogicalSession(
    store: BizStore,
    logicalSessionId: string,
    roomId?: string | null,
  ): Promise<{ logicalSessionId: string; piConversationId: string }> {
    const id = logicalSessionId.trim();
    if (!id) throw new Error("logicalSessionId required");
    const existing = store.getSessionMap(id);
    if (existing && existing.status === "active") {
      return { logicalSessionId: id, piConversationId: existing.pi_conversation_id };
    }
    const conversation = await host.harness.createConversation(
      { ownership: { kind: "ownerless" } },
      BACKGROUND_CONTEXT,
    );
    await conversation.configure(
      {
        model: defaultModel,
        thinkingLevel: "off",
        extensions: [...extensions],
        tools: extensions.flatMap((e) => e.tools ?? []),
      },
      BACKGROUND_CONTEXT,
    );
    const piConversationId = String(conversation.id);
    store.upsertSessionMap({
      logicalSessionId: id,
      piConversationId,
      roomId: roomId ?? null,
      status: "active",
    });
    return { logicalSessionId: id, piConversationId };
  }

  return {
    host,
    deliveryDeps,
    ensureLogicalSession,
    async close() {
      try {
        await host.close();
      } catch {
        /* ignore */
      }
    },
  };
}
