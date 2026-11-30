import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import {
  AttentionWorkspace,
  type AttentionWorkspaceProps,
} from "~/domains/work/attention/AttentionResourceView";
import { projectAttention } from "~/domains/work/attention/attentionController";
import { domainWithGrant, emptyObservation } from "./attentionFixtures";

vi.mock("~/state/exodus", () => ({ newExodusRequestId: vi.fn() }));
vi.mock("~/domains/work/attention/useAttentionController", () => ({
  useAttentionController: vi.fn(),
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(props: AttentionWorkspaceProps) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <AttentionWorkspace {...props} />
    </GTProvider>,
  );
}

it.each([
  ["loading", "Loading attention"],
  ["error", "Unable to load attention"],
  ["ready", "Nothing waiting for you"],
] as const)("renders the %s workspace without issuing a command", (status, text) => {
  const dispatch = vi.fn(async () => true);
  const html = render({ status, pendingItems: [], dispatch });
  expect(html).toContain(text);
  expect(dispatch).not.toHaveBeenCalled();
});

it("offers a project-grant decision and a source link inline", () => {
  const dispatch = vi.fn(async () => true);
  const { card } = projectAttention({
    domainState: domainWithGrant,
    observationState: emptyObservation,
  });
  const html = render({ pendingItems: card.pendingItems, dispatch, onOpenSource: vi.fn() });
  expect(html).toContain(">Approve</button>");
  expect(html).toContain(">Deny</button>");
  expect(html).toContain(">Go to source</button>");
  expect(dispatch).not.toHaveBeenCalled();
});
