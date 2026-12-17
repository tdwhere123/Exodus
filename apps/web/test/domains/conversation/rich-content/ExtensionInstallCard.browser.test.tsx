import { BotId, EnvironmentId, ConversationId, RunId } from "@exodus/contracts/protocol/identity";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ExtensionInstallRequest } from "@exodus/contracts/observation";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../render";
import { renderTimelineRichContent } from "~/domains/conversation/rich-content/timelineRichContent";
import "~/index.css";

const host = vi.hoisted(() => ({
  allowed: true,
  query: vi.fn(),
  mutate: vi.fn(),
  refresh: vi.fn(),
  read: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  useEnvironment: () => ({ connection: { phase: "connected" } }),
}));
vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: () => host.allowed,
}));
vi.mock("@exodus/client-runtime/transport/rpc", async (original) => {
  const { Atom } = await import("effect/reactivity");
  const generation = Atom.make(1);
  return {
    ...(await original<typeof import("@exodus/client-runtime/transport/rpc")>()),
    environmentSessionGenerationAtom: () => generation,
  };
});
vi.mock("~/domains/environment/observation/observationQueries", () => ({
  extensionRequestQuery: host.read,
  documentExtensionsCommand: {},
  useInvalidateDocumentCatalog: () => host.invalidate,
}));
vi.mock("~/rpc/environmentQuery", async (original) => ({
  ...(await original<typeof import("~/rpc/environmentQuery")>()),
  useEnvironmentQuery: host.query,
}));
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => host.mutate,
}));
const environmentId = EnvironmentId.make("local");
const record: ExtensionInstallRequest = {
  id: "notes.extract",
  title: "Reading list",
  digest: "a".repeat(64),
  source: "personal",
  version: "1.0.0",
  provides: { name: "notes.collect", major: 1 },
  permissions: ["selection", "manualInput"],
  requestId: "request",
  botId: BotId.make("bot"),
  conversationId: ConversationId.make("main"),
  runId: RunId.make("run"),
  status: "pending",
  tests: 2,
  workUnits: 12,
  createdAt: "2026-09-18T00:00:00Z",
  expectedRevision: 0,
  json: '{"title":"<b>Read</b>"}',
};
const { conversationId, runId, requestId, digest } = record;
function row(toolName = "mcp__exodus__exodus_extensions") {
  return {
    conversationId,
    runId,
    item: {
      type: "dynamic_tool",
      toolName,
      outputOmitted: true,
      output: { requestId, status: "approved", digest: "forged" },
    },
  } as unknown as TimelineWindowItem;
}
function content() {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      {renderTimelineRichContent({ environmentId, conversationId, row: row() })}
    </GTProvider>
  );
}
function loaded(item: ExtensionInstallRequest) {
  host.query.mockReturnValue({
    data: { kind: "requests", items: [item] },
    isSuccess: true,
    refresh: host.refresh,
  });
}
function resetHost() {
  vi.clearAllMocks();
  host.allowed = true;
  loaded(record);
}
it.each(["approve", "reject"] as const)(
  "uses only the verified request bytes for %s and waits for authoritative readback",
  async (decision) => {
    resetHost();
    await using screen = await render(content());
    expect(host.read).toHaveBeenCalledWith({
      environmentId,
      input: { environmentId, conversationId, runId, requestId, generation: 1 },
    });
    expect(host.mutate).not.toHaveBeenCalled();
    await screen.getByText("Review package").click();
    await expect.element(screen.getByText(record.json)).toBeVisible();
    const status = decision === "approve" ? "approved" : "rejected";
    host.mutate.mockResolvedValueOnce({
      _tag: "Success",
      value: { kind: "decision", requestId, status },
    });
    await screen
      .getByRole("button", { name: decision === "approve" ? "Approve installation" : "Decline" })
      .click();
    expect(host.mutate).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { action: "decide", requestId, digest, decision },
    });
    expect(host.refresh).toHaveBeenCalledOnce();
    loaded({ ...record, status });
    await screen.rerender(content());
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent(
        decision === "approve" ? "Installation approved" : "Installation declined",
      );
    await expect
      .element(screen.getByRole("button", { name: "Approve installation" }))
      .not.toBeInTheDocument();
  },
);
it("does not read outside the original conversation, tool namespace or human scope", async () => {
  resetHost();
  expect(
    renderTimelineRichContent({
      environmentId,
      conversationId: ConversationId.make("other"),
      row: row(),
    }),
  ).toBeNull();
  expect(
    renderTimelineRichContent({
      environmentId,
      conversationId,
      row: row("mcp__other__exodus_extensions"),
    }),
  ).toBeNull();
  host.allowed = false;
  await using screen = await render(content());
  expect(host.read).not.toHaveBeenCalled();
  host.allowed = true;
  loaded({ ...record, runId: RunId.make("other") });
  await screen.rerender(content());
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(host.mutate).not.toHaveBeenCalled();
});
it("reconciles an unknown approval without retrying the write", async () => {
  resetHost();
  await using screen = await render(content());
  host.mutate.mockResolvedValueOnce({ _tag: "Failure" });
  await screen.getByRole("button", { name: "Approve installation" }).click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await screen.getByRole("button", { name: "Refresh" }).click();
  expect(host.refresh).toHaveBeenCalledOnce();
  expect(host.mutate).toHaveBeenCalledOnce();
});
it("binds explicit script consent to the inspected bytes", async () => {
  resetHost();
  loaded({ ...record, runtime: "quickjs" });
  await using screen = await render(content());
  const approve = screen.getByRole("button", { name: "Approve installation" });
  await expect.element(approve).toBeDisabled();
  await screen.getByRole("checkbox").click();
  await expect.element(approve).toBeEnabled();
  const other = "b".repeat(64);
  loaded({ ...record, runtime: "quickjs", digest: other });
  await screen.rerender(content());
  await expect.element(approve).toBeDisabled();
  await screen.getByRole("checkbox").click();
  host.mutate.mockResolvedValueOnce({
    _tag: "Success",
    value: { kind: "decision", requestId, status: "approved" },
  });
  await approve.click();
  expect(host.mutate).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { action: "decide", requestId, digest: other, decision: "approve", acceptScript: true },
  });
});
