import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  sessionGrantsScope,
  type AuthEnvironmentScope,
  type AuthSessionState,
} from "@exodus/contracts/access";
import { TimelineWindowItem } from "@exodus/contracts/conversation";
import { DraftTaskReviewView, type DraftProposalSnapshot } from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../render";
import "~/index.css";

const mocks = vi.hoisted(() => ({
  command: {},
  decide: vi.fn(),
  refresh: vi.fn(),
  taskReview: vi.fn(),
}));
const at = "2027-01-01T11:20:00.000Z";
const decodeReview = Schema.decodeUnknownSync(DraftTaskReviewView);
const review = decodeReview({
  reviewId: "review-1",
  manifestDigest: "e".repeat(64),
  environmentId: "host-a",
  runId: "run-a",
  threadId: "thread-a",
  bindingId: "binding-a",
  bindingGeneration: 1,
  conversationId: "conversation-a",
  botId: "bot-a",
  authorLabel: "Ada",
  projectId: "project-a",
  cwd: "/repo",
  rootIdentity: { device: "1", inode: "2", birthtime: null },
  grantRevision: 1,
  createdAt: at,
  status: "proposed",
  receipt: null,
  files: [
    {
      proposalId: "one",
      relativePath: "confidential-proposal.txt",
      baseDigest: "a".repeat(64),
      resultDigest: "b".repeat(64),
      baseContents: "old text\n",
      content: "proposed text\n",
    },
  ],
});
const row = Schema.decodeSync(TimelineWindowItem)({
  displayOrder: 0,
  conversationId: review.conversationId,
  bindingId: review.bindingId,
  bindingGeneration: review.bindingGeneration,
  threadId: review.threadId,
  projectId: review.projectId,
  turnItemId: "tool-item",
  runId: review.runId,
  messageId: null,
  textPreview: "",
  createdAt: at,
  item: {
    type: "dynamic_tool",
    id: "tool-item",
    threadId: review.threadId,
    runId: review.runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: null,
    startedAt: DateTime.makeUnsafe(at),
    completedAt: DateTime.makeUnsafe(at),
    updatedAt: DateTime.makeUnsafe(at),
    toolName: "exodus_file_draft",
    input: {},
    output: {
      operation: "submit_task",
      status: "proposed",
      reviewId: review.reviewId,
      manifestDigest: review.manifestDigest,
      reused: false,
    },
  },
});
const grants = [
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
];
const owner = {
  authenticated: true,
  localSubjectId: "owner",
  scopes: grants,
  permissions: grants,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
} satisfies AuthSessionState;
const session = Atom.make<AuthSessionState | "unauthenticated" | null>(owner);
const generation = Atom.make(1);
const queryState = Atom.make<AsyncResult.AsyncResult<DraftTaskReviewView, unknown>>(
  AsyncResult.initial(true),
);
const queryAtom = Atom.readable(
  (get) => get(queryState),
  () => mocks.refresh(),
);
const publication = Atom.make<AsyncResult.AsyncResult<DraftProposalSnapshot, unknown>>(
  AsyncResult.initial(true),
);

vi.mock("@exodus/client-runtime/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@exodus/client-runtime/workspace")>();
  return {
    ...actual,
    createWorkspaceCollaborationCommands: () => ({
      taskReview: (...args: unknown[]) => {
        mocks.taskReview(...args);
        return queryAtom;
      },
      draftProposals: () => publication,
      decideDraftTaskReview: mocks.command,
    }),
  };
});
vi.mock("~/environments/access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/access")>();
  return {
    ...actual,
    environmentSession: { ...actual.environmentSession, verifiedSessionAtom: () => session },
    useEnvironmentScope: (_host: unknown, scope: AuthEnvironmentScope) => {
      const state = useAtomValue(session);
      return state !== null && state !== "unauthenticated" && sessionGrantsScope(state, scope);
    },
  };
});
vi.mock("~/connection/catalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/connection/catalog")>();
  return {
    ...actual,
    environmentCatalog: { ...actual.environmentCatalog, sessionGenerationAtom: () => generation },
  };
});
vi.mock("~/environments/workspace/filesystem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/workspace/filesystem")>();
  return {
    ...actual,
    useFilesystemReadAccess: () => {
      const state = useAtomValue(session);
      return {
        canReadFiles:
          state !== null &&
          state !== "unauthenticated" &&
          sessionGrantsScope(state, AuthFilesystemReadScope),
        isPending: state === null,
        error: null,
      };
    },
  };
});
vi.mock("~/rpc/atomHooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/rpc/atomHooks")>();
  return {
    ...actual,
    useAtomCommand: (command: unknown) => (command === mocks.command ? mocks.decide : vi.fn()),
  };
});

import { renderTimelineToolReceipt } from "~/domains/conversation/rich-content/display/renderTimelineToolReceipt";

it("keeps the same verified review during refresh, re-reads equal publication payloads, and discards old identity data", async () => {
  const registry = AtomRegistry.make();
  mocks.refresh.mockImplementation(() =>
    registry.set(queryState, AsyncResult.waiting(registry.get(queryState))),
  );
  mocks.decide.mockReset();
  const received = (value: DraftTaskReviewView, timestamp: number) =>
    AsyncResult.success(value, { timestamp });
  const processing = decodeReview({
    ...review,
    receipt: {
      reviewId: review.reviewId,
      requestId: "request-1",
      manifestDigest: review.manifestDigest,
      decision: "apply",
      state: "processing",
      progressVersion: 1,
      decidedAt: at,
      updatedAt: at,
      stopReason: null,
      outcomes: [{ proposalId: "one", status: "applying", attemptedAt: at }],
    },
  });
  const settled = decodeReview({
    ...processing,
    receipt: {
      ...processing.receipt,
      state: "settled",
      progressVersion: 2,
      outcomes: [
        {
          proposalId: "one",
          status: "applied",
          attemptedAt: at,
          finishedAt: at,
          writtenRevision: { digest: "b".repeat(64), mtimeNs: "1", byteSize: 14 },
        },
      ],
    },
  });
  try {
    await using screen = await render(
      <RegistryContext value={registry}>
        <GTProvider locale="en" translations={{ en: {} }}>
          {renderTimelineToolReceipt({
            row,
            environmentId: review.environmentId,
            conversationId: review.conversationId,
          })}
        </GTProvider>
      </RegistryContext>,
      { router: false },
    );
    const filename = screen.getByText("confidential-proposal.txt", { exact: true });
    const apply = screen.getByRole("button", { name: "Apply changes", exact: true });
    const reject = screen.getByRole("button", { name: "Don't apply", exact: true });
    const refresh = screen.getByRole("button", { name: "Refresh review" });
    await expect.element(screen.getByText("Loading review…")).toBeVisible();
    await expect.element(filename).not.toBeInTheDocument();
    await act(() => registry.set(queryState, received(review, 1)));
    await expect.element(filename).toBeVisible();
    await expect.element(apply).toBeEnabled();
    const firstPatch = screen.container.querySelector('[data-slot="draft-proposal-patch"]');
    expect(firstPatch?.textContent).toContain("+proposed text");
    const count = mocks.refresh.mock.calls.length;
    // The actual WS payload contains proposals only, with no task bodies or receipt metadata.
    await act(() =>
      registry.set(publication, AsyncResult.success({ proposals: [] }, { timestamp: 2 })),
    );
    await expect.poll(() => mocks.refresh.mock.calls.length).toBe(count + 1);
    await expect.element(filename).toBeVisible();
    expect(screen.container.querySelector('[data-slot="draft-proposal-patch"]')).toBe(firstPatch);
    await expect.element(apply).toBeDisabled();
    await expect.element(reject).toBeDisabled();
    await expect.element(screen.getByText("Refreshing review…")).toBeVisible();
    await act(() => registry.set(queryState, received(processing, 3)));
    await expect.element(screen.getByText("Review decision is processing…")).toBeVisible();
    await expect.element(apply).not.toBeInTheDocument();
    await userEvent.click(refresh);
    await expect.element(refresh).toBeDisabled();
    await act(() => registry.set(queryState, received(processing, 4)));
    await expect.element(refresh).toBeEnabled();
    const afterManual = mocks.refresh.mock.calls.length;
    await act(() =>
      registry.set(publication, AsyncResult.success({ proposals: [] }, { timestamp: 5 })),
    );
    await expect.poll(() => mocks.refresh.mock.calls.length).toBe(afterManual + 1);
    await expect.element(filename).toBeVisible();
    await act(() => registry.set(queryState, received(settled, 6)));
    await expect.element(screen.getByText("All proposed changes were applied.")).toBeVisible();
    await expect.element(refresh).not.toBeInTheDocument();
    expect(mocks.decide).not.toHaveBeenCalled();

    // Even when the query fixture still holds the same prior answer, a new verified subject
    // cannot see it until a fresh exact read answers in that scope.
    await act(() => registry.set(session, { ...owner, localSubjectId: "other" }));
    await expect.element(filename).not.toBeInTheDocument();
    await act(() => registry.set(queryState, AsyncResult.failure(Cause.fail(new Error("denied")))));
    await expect.element(screen.getByText("Review preview unavailable.")).toBeVisible();
    await expect.element(filename).not.toBeInTheDocument();
    await userEvent.click(refresh);
    await act(() => registry.set(queryState, received(review, 7)));
    await expect.element(filename).toBeVisible();
    await act(() =>
      registry.set(session, {
        ...owner,
        localSubjectId: "other",
        scopes: [AuthOrchestrationReadScope],
        permissions: [AuthOrchestrationReadScope],
      }),
    );
    await expect.element(filename).not.toBeInTheDocument();
    await expect.element(apply).not.toBeInTheDocument();

    // Reconnection can mount with a cached answer before the lightweight
    // subscription has emitted. The new generation must still re-read it.
    const beforeReconnect = mocks.refresh.mock.calls.length;
    await act(() => {
      registry.set(publication, AsyncResult.initial(true));
      registry.set(queryState, received(settled, 8));
      registry.set(generation, 2);
      registry.set(session, owner);
    });
    await expect.poll(() => mocks.refresh.mock.calls.length).toBe(beforeReconnect + 1);
    await expect.element(screen.getByText("Loading review…")).toBeVisible();
    await expect.element(filename).not.toBeInTheDocument();
    await act(() => registry.set(queryState, received(review, 9)));
    await expect.element(filename).toBeVisible();
    await expect.element(apply).toBeEnabled();
    expect(mocks.decide).not.toHaveBeenCalled();
    expect(mocks.taskReview).toHaveBeenCalledWith(
      { environmentId: review.environmentId, input: { reviewId: review.reviewId } },
      expect.any(String),
    );
  } finally {
    registry.dispose();
  }
});
