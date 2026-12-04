import { AuthSourceControlWriteScope } from "@exodus/contracts/access";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { GitRepositoryActions } from "~/domains/git/connected/GitRepositoryActions";
import { GitWorkbench } from "~/domains/git/workbench/GitWorkbench";
import type { GitWorkspaceCopy } from "~/domains/git/workbench/gitWorkbenchTypes";
import { render } from "../../../render";

const calls = vi.hoisted(() => ({
  startClone: vi.fn(async () => ({ _tag: "Success" as const, value: {} })),
}));

vi.mock("~/state/session", () => ({
  useEnvironmentScope: (_environmentId: string, scope: string) =>
    scope === AuthSourceControlWriteScope,
}));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({
    isSuccess: false,
    isPending: false,
    data: null,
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
    createWorktree: vi.fn(),
    refreshBranch: vi.fn(),
  },
}));
vi.mock("~/state/sourceControl", () => ({
  sourceControlEnvironment: {
    startProjectClone: calls.startClone,
    startSignIn: vi.fn(),
    waitForSignIn: vi.fn(),
    cancelSignIn: vi.fn(),
    publishRepository: vi.fn(),
    checkStarred: vi.fn(),
    star: vi.fn(),
    checkAppAccess: vi.fn(),
    discovery: () => null,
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
  await expect
    .element(page.getByRole("menuitemradio", { name: /\/repo\/wt-9/ }))
    .toBeVisible();
});
