import { AuthSourceControlWriteScope } from "@exodus/contracts/access";
import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { PullRequestDetail, PullRequestRef } from "@exodus/contracts/workspace";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { PullRequestWorkbench } from "~/domains/environment/secondary/pull-request/PullRequestWorkbench";
import { render } from "../../../render";

const calls = vi.hoisted(() => ({
  generate: vi.fn(async () => ({ _tag: "Success" as const, value: { guide: null } })),
}));

vi.mock("~/environments/environments", () => ({
  useEnvironment: () => ({ connection: { phase: "connected" } }),
}));
vi.mock("~/environments/access", () => ({
  useEnvironmentScope: (_environmentId: string, scope: string) =>
    scope === AuthSourceControlWriteScope,
}));
vi.mock("~/rpc/environmentQuery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/rpc/environmentQuery")>();
  return {
    ...actual,
    useEnvironmentQuery: () => ({
      isSuccess: true,
      isPending: false,
      data: null,
      error: null,
      dataUpdatedAt: 0,
      refresh: vi.fn(),
    }),
  };
});
vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: (command: unknown) => command,
}));
vi.mock("~/environments/workspace/sourceControl", () => ({
  pullRequestEnvironment: {
    activity: () => "activity",
    reviewGuide: () => "guide",
    generateReviewGuide: calls.generate,
    changeBreakdown: () => "breakdown",
  },
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const environmentId = EnvironmentId.make("env-pr");
const reference = {
  projectId: ProjectId.make("proj-pr"),
  repository: "exodus/app",
  number: 42,
} as PullRequestRef;

it("asks the server to generate a pull request review guide", async () => {
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <PullRequestWorkbench
        environmentId={environmentId}
        reference={reference}
        detail={
          {
            headSha: "abc123",
            capabilities: {
              comment: true,
              review: { reply: true, resolve: true },
              reactions: true,
            },
          } as PullRequestDetail
        }
        files={[]}
        patch={undefined}
        refreshing={false}
        refresh={() => {}}
      />
    </GTProvider>,
  );
  await screen.getByRole("tab", { name: "Guide" }).click();
  await screen.getByRole("button", { name: "Generate review guide" }).click();
  expect(calls.generate).toHaveBeenCalledWith({ environmentId, input: reference });
});
