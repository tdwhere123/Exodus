import { AuthSourceControlWriteScope } from "@exodus/contracts/access";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { GitRepositoryActions } from "~/domains/git/connected/GitRepositoryActions";
import { GitWorkbench } from "~/domains/git/workbench/GitWorkbench";
import type { GitWorkspaceCopy } from "~/domains/git/workbench/gitWorkbenchTypes";
import { render } from "../../../render";

const calls = vi.hoisted(() => ({
  startClone: vi.fn<() => Promise<unknown>>(async () => ({ _tag: "Success", value: {} })),
  createWorktree: vi.fn<() => Promise<unknown>>(async () => ({ _tag: "Success", value: {} })),
  startSignIn: vi.fn<() => Promise<unknown>>(),
  waitForSignIn: vi.fn<() => Promise<unknown>>(),
  cancelSignIn: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("~/state/session", () => ({
  useEnvironmentScope: (_environmentId: string, scope: string) =>
    scope === AuthSourceControlWriteScope,
}));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({
    isSuccess: false,
    isPending: false,
    data:
      query === "forge-discovery"
        ? {
            sourceControlProviders: [
              {
                kind: "github",
                label: "GitHub Fixture",
                auth: { host: Option.some("github.fixture.invalid") },
                appSignIn: true,
              },
              {
                kind: "gitlab",
                label: "GitLab Fixture",
                auth: { host: Option.some("gitlab.fixture.invalid") },
                appSignIn: true,
              },
            ],
          }
        : null,
    error: null,
    refresh: () => {},
  }),
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    typeof command === "function" ? command : vi.fn(async () => ({ _tag: "Success", value: {} })),
}));
vi.mock("~/state/vcs", () => ({
  vcsEnvironment: {
    init: vi.fn(),
    createWorktree: calls.createWorktree,
    refreshBranch: vi.fn(),
  },
}));
vi.mock("~/state/sourceControl", () => ({
  sourceControlEnvironment: {
    startProjectClone: calls.startClone,
    startSignIn: calls.startSignIn,
    waitForSignIn: calls.waitForSignIn,
    cancelSignIn: calls.cancelSignIn,
    publishRepository: vi.fn(),
    checkStarred: vi.fn(),
    star: vi.fn(),
    checkAppAccess: vi.fn(),
    discovery: () => "forge-discovery",
    repository: () => null,
  },
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const environmentId = EnvironmentId.make("env-git");

function localized(node: ReactNode) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>
  );
}

it("starts a project clone from the repository actions", async () => {
  await using screen = await render(
    localized(<GitRepositoryActions environmentId={environmentId} cwd="/repo/main" isRepo />),
  );
  await screen.getByRole("button", { name: "Clone repository" }).click();
  await page.getByRole("textbox", { name: "Project title" }).fill("Mirror");
  await page.getByRole("textbox", { name: "Destination path" }).fill("/tmp/mirror");
  await page.getByRole("button", { name: "Start clone" }).click();
  expect(calls.startClone).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId,
      input: expect.objectContaining({
        title: "Mirror",
        destinationPath: "/tmp/mirror",
      }),
    }),
  );
});

it("keeps a rejected worktree creation error in its dialog and lets the user retry", async () => {
  const error = "Could not launch the managed process (containment_unavailable).";
  calls.createWorktree.mockResolvedValueOnce({
    _tag: "Failure",
    cause: Cause.fail(new Error(error)),
  });
  await using screen = await render(
    localized(<GitRepositoryActions environmentId={environmentId} cwd="/repo/main" isRepo />),
  );
  await screen.getByRole("button", { name: "Create worktree" }).click();
  const dialog = page.getByRole("dialog", { name: "Create worktree" });
  const ref = dialog.getByRole("textbox", { name: "Ref name" });
  await ref.fill("feature");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect.element(dialog.getByRole("alert")).toHaveTextContent(error);
  await expect.element(ref).toHaveValue("feature");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Create worktree" }).click();
  await expect.element(dialog.getByRole("alert")).not.toBeInTheDocument();
});

it("keeps a clone request failure in its own dialog", async () => {
  const error = "The host declined the clone.";
  calls.startClone.mockResolvedValueOnce({ _tag: "Failure", cause: Cause.fail(new Error(error)) });
  await using screen = await render(
    localized(<GitRepositoryActions environmentId={environmentId} cwd="/repo/main" isRepo />),
  );
  await screen.getByRole("button", { name: "Clone repository" }).click();
  const dialog = page.getByRole("dialog", { name: "Clone repository" });
  await dialog.getByRole("textbox", { name: "Project title" }).fill("Mirror");
  await dialog.getByRole("textbox", { name: "Destination path" }).fill("/tmp/fixture-mirror");
  await dialog.getByRole("button", { name: "Start clone" }).click();
  await expect.element(dialog.getByRole("alert")).toHaveTextContent(error);
});

it("cancels the exact Forge the user chose and ignores a settled wait from an older attempt", async () => {
  calls.startSignIn.mockClear();
  calls.waitForSignIn.mockClear();
  calls.cancelSignIn.mockClear();
  let firstWait: (value: unknown) => void = () => {};
  let secondWait: (value: unknown) => void = () => {};
  calls.startSignIn
    .mockResolvedValueOnce({
      _tag: "Success",
      value: {
        userCode: "FIRST-CODE",
        verificationUri: "https://gitlab.fixture.invalid/code",
        expiresAt: 1,
      },
    })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: {
        userCode: "SECOND-CODE",
        verificationUri: "https://github.fixture.invalid/code",
        expiresAt: 1,
      },
    });
  calls.waitForSignIn
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          firstWait = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          secondWait = resolve;
        }),
    );
  calls.cancelSignIn.mockResolvedValueOnce({ _tag: "Success" });

  await using screen = await render(
    localized(<GitRepositoryActions environmentId={environmentId} cwd="/repo/main" isRepo />),
  );
  await screen.getByRole("button", { name: "Forge", exact: true }).click();
  const signIn = screen.getByRole("button", { name: "Sign in", exact: true });
  await signIn.nth(1).click();
  await expect.element(screen.getByText(/FIRST-CODE/)).toBeVisible();
  await expect.element(signIn.nth(0)).toBeDisabled();
  await expect.element(signIn.nth(1)).toBeDisabled();
  await screen.getByRole("button", { name: "Cancel sign-in" }).click();
  expect(calls.cancelSignIn).toHaveBeenCalledWith({
    environmentId,
    input: { provider: "gitlab", host: "gitlab.fixture.invalid" },
  });

  await signIn.nth(0).click();
  await expect.element(screen.getByText(/SECOND-CODE/)).toBeVisible();
  firstWait({ _tag: "Failure", cause: Cause.fail(new Error("Previously canceled attempt")) });
  await Promise.resolve();
  await expect.element(screen.getByText(/SECOND-CODE/)).toBeVisible();
  secondWait({ _tag: "Success", value: { account: "Synthetic" } });
  await expect.element(screen.getByText(/SECOND-CODE/)).not.toBeInTheDocument();
});

it("leaves the active sign-in prompt and retry button visible if cancellation fails", async () => {
  calls.startSignIn.mockResolvedValueOnce({
    _tag: "Success",
    value: {
      userCode: "RETRY-CODE",
      verificationUri: "https://gitlab.fixture.invalid/code",
      expiresAt: 1,
    },
  });
  let finishWait: (value: unknown) => void = () => {};
  calls.waitForSignIn.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishWait = resolve;
      }),
  );
  calls.cancelSignIn
    .mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new Error("Fixture cancellation failed")),
    })
    .mockResolvedValueOnce({ _tag: "Success" });
  await using screen = await render(
    localized(<GitRepositoryActions environmentId={environmentId} cwd="/repo/main" isRepo />),
  );
  await screen.getByRole("button", { name: "Forge", exact: true }).click();
  await screen.getByRole("button", { name: "Sign in", exact: true }).nth(1).click();
  const cancel = screen.getByRole("button", { name: "Cancel sign-in" });
  await cancel.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Fixture cancellation failed");
  await expect.element(screen.getByText(/RETRY-CODE/)).toBeVisible();
  await expect.element(cancel).toBeEnabled();
  await cancel.click();
  await expect.element(screen.getByText(/RETRY-CODE/)).not.toBeInTheDocument();
  finishWait({ _tag: "Failure", cause: Cause.fail(new Error("Previously canceled attempt")) });
});

it("shows the ninth git work copy in the selector", async () => {
  const copies: GitWorkspaceCopy[] = [
    {
      id: "main",
      kind: "main",
      branch: "main",
      worktreePath: "/repo/main",
      changedFilesCount: 0,
    },
    ...Array.from({ length: 9 }, (_, index) => {
      const number = index + 1;
      return {
        id: `isolated:/repo/wt-${number}`,
        kind: "isolated" as const,
        branch: "feat/worker",
        label: `Worker ${number}`,
        worktreePath: `/repo/wt-${number}`,
        changedFilesCount: 0,
      };
    }),
  ];
  await using screen = await render(
    localized(
      <GitWorkbench
        workspaceCopies={copies}
        conflicts={[]}
        staged={[]}
        unstaged={[]}
        commits={[]}
      />,
    ),
  );
  await screen.getByRole("button", { name: /Main workspace/ }).click();
  await expect.element(page.getByRole("menuitemradio", { name: /\/repo\/wt-9/ })).toBeVisible();
});
