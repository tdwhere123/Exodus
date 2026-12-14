import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import {
  AttentionWorkspace,
  type AttentionWorkspaceProps,
} from "~/domains/work/attention/AttentionResourceView";
import { projectAttention } from "~/domains/work/attention/attentionController";
import {
  attentionThread,
  bindingFor,
  domainWithGrant,
  emptyObservation,
  runtimeRequest,
} from "./attentionFixtures";

vi.mock("~/environments/exodus", () => ({ newExodusRequestId: vi.fn() }));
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

it("shows the Room approval action before its parameters and decision buttons", () => {
  const binding = bindingFor("room_member");
  const thread = attentionThread("room_member", [runtimeRequest("permission")]);
  const { card } = projectAttention({
    domainState: {
      ...domainWithGrant,
      projectGrantRequests: {},
      bindings: { [binding.bindingId]: binding },
    },
    observationState: emptyObservation,
    threads: [
      {
        ...thread,
        approvals: (thread.approvals ?? []).map((request) => ({
          ...request,
          title: "Allow mcp__exodus__exodus_ui?",
          detail: '{"title":"Room rich choice"}',
        })),
      },
    ],
  });
  const dispatch = vi.fn(async () => true);
  const html = render({ pendingItems: card.pendingItems, dispatch });
  const title = html.indexOf("Allow mcp__exodus__exodus_ui?");
  expect(title).toBeGreaterThan(-1);
  expect(title).toBeLessThan(html.indexOf("Room rich choice"));
  const approveButton = [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].find(
    ([markup]) => markup.replace(/<[^>]*>/g, "").trim() === "Approve",
  );
  expect(approveButton?.index).toBeGreaterThan(title);
  expect(dispatch).not.toHaveBeenCalled();
});
