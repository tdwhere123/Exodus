import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { SendStatusPill } from "~/domains/interaction/composer/ComposerControls";
import type { ComposerSendState } from "~/domains/interaction/target/interactionTargetTypes";
import { RequestId } from "@exodus/contracts/protocol/identity";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const requestId = RequestId.make("req-model-readiness");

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
