import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { SendStatusPill } from "~/domains/interaction/composer/ComposerControls";
import { deriveComposerModelSummary } from "~/domains/interaction/composer/composerProjection";
import type { ComposerSendState } from "~/domains/interaction/target/interactionTargetTypes";
import { ProviderDriverKind, RequestId } from "@exodus/contracts/protocol/identity";
import type { ForkProjection } from "@exodus/contracts/conversation";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  botId,
  makeWorkspaceDomainState,
} from "../../conversation/conversationWorkspace.test-fixtures";
import {
  CONV_FORK,
  FORK_TARGET,
  MAIN_TARGET,
  PROVIDER_MAIN,
  ROOM_TARGET,
} from "./composer.test-fixtures";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const requestId = RequestId.make("req-model-readiness");

it("checks the effective model, distinguishes a missing catalog and leaves Room routing to the host", () => {
  const state = makeWorkspaceDomainState();
  const main = { ...MAIN_TARGET, botId };
  const fork = { ...FORK_TARGET, botId };
  const selection = { instanceId: PROVIDER_MAIN, model: "local/reader", effort: "off" };
  const provider: ServerProvider = {
    instanceId: PROVIDER_MAIN,
    driver: ProviderDriverKind.make("pi"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-01T00:00:00.000Z",
    models: [{ slug: selection.model, name: "Reader", isCustom: false, capabilities: null }],
    skills: [],
    slashCommands: [],
  };
  const configured = {
    ...state,
    bots: { [botId]: { ...state.bots[botId]!, defaultModel: selection } },
  };
  expect(deriveComposerModelSummary(state, main, [provider])?.blockedReason).toBe("unconfigured");
  expect(deriveComposerModelSummary(configured, main)?.blockedReason).toBe("unknown");
  expect(deriveComposerModelSummary(configured, main, [])?.blockedReason).toBe(
    "provider_unavailable",
  );
  expect(deriveComposerModelSummary(configured, main, [provider])?.blockedReason).toBeUndefined();
  const hydrating = deriveComposerModelSummary(
    configured,
    main,
    [provider],
    undefined,
    undefined,
    undefined,
    undefined,
    false,
  );
  expect(hydrating).toMatchObject({ modelLabel: "Reader", blockedReason: "unknown" });
  expect(hydrating?.options).toBeUndefined();
  expect(deriveComposerModelSummary(state, ROOM_TARGET, [])).toBeUndefined();
  const forkSummary = (modelOverride: ForkProjection["modelOverride"]) =>
    deriveComposerModelSummary(
      {
        ...configured,
        forks: { [CONV_FORK]: { botId, modelOverride } as ForkProjection },
      },
      fork,
      [provider],
    );
  expect(forkSummary(null)?.blockedReason).toBeUndefined();
  expect(forkSummary({ ...selection, model: "local/missing" })?.blockedReason).toBe(
    "model_unavailable",
  );
});

function renderPill(state: ComposerSendState): string {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <SendStatusPill state={state} />
    </GTProvider>,
  );
}

it("says the model is not ready and keeps the workspace sentence for a real workspace failure", () => {
  const effortHtml = renderPill({
    phase: "error",
    requestId,
    reason: "effort_unavailable",
  });
  expect(effortHtml).toContain(
    "This effort is not supported for this model in the current workspace.",
  );
  expect(effortHtml).not.toContain("Could not prepare a workspace");

  const modelHtml = renderPill({
    phase: "error",
    requestId,
    reason: "model_unavailable",
  });
  expect(modelHtml).toContain("This model is not ready: the model is unavailable.");
  expect(modelHtml).not.toContain("Could not prepare a workspace");

  const providerHtml = renderPill({
    phase: "error",
    requestId,
    reason: "provider_unavailable",
  });
  expect(providerHtml).toContain("This model is not ready: the provider is unavailable.");

  const unconfiguredHtml = renderPill({
    phase: "error",
    requestId,
    reason: "unconfigured",
  });
  expect(unconfiguredHtml).toContain("This model is not ready: no model is configured.");

  const workspaceHtml = renderPill({
    phase: "error",
    requestId,
    reason: "configuration_unavailable",
  });
  expect(workspaceHtml).toContain("Could not prepare a workspace for this conversation.");
  expect(workspaceHtml).not.toContain("This model is not ready");
});
