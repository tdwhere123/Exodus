import "../conversation.test.css";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { render } from "../../../render";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { LinkRequestCard } from "~/domains/conversation/rows/LinkRequestCard";
import { ProposedPlanCard } from "~/domains/conversation/rows/ProposedPlanCard";
import { SecretRequestCard } from "~/domains/conversation/rows/SecretRequestCard";
import {
  WorkLogBlock,
  WorkLogButton,
  WorkLogDetails,
  WorkLogRow,
} from "~/domains/conversation/rows/WorkLog";

const ENV_ID = EnvironmentId.make("env-1");

describe("Conversation work row cards", () => {
  it("renders WorkLog containers, interactive WorkLogButton, and selectable WorkLogDetails", async () => {
    const onClick = vi.fn();
    await using screen = await render(
      <WorkLogBlock>
        <WorkLogButton label="3 tool calls" onClick={onClick} />
        <WorkLogRow label="Read file">
          <WorkLogDetails>
            <span>line output</span>
          </WorkLogDetails>
        </WorkLogRow>
      </WorkLogBlock>,
    );

    await userEvent.click(screen.getByRole("button", { name: "3 tool calls" }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.container.textContent).toContain("line output");
  });

  it("collapses long plans, expands on click, and submits save-to-workspace via callback", async () => {
    const longPlan = Array.from({ length: 24 }, (_, idx) => `${idx + 1}. Step ${idx + 1}`).join(
      "\n",
    );
    const onSave = vi.fn().mockResolvedValue({ status: "saved", relativePath: "docs/plan.md" });

    await using screen = await render(
      <ProposedPlanCard
        planMarkdown={`# Rollout Plan\n\n${longPlan}`}
        environmentId={ENV_ID}
        cwd="/repo"
        workspaceRoot="/repo"
        canWriteFiles
        onSaveToWorkspace={onSave}
      />,
    );

    await expect.element(screen.getByRole("button", { name: "Expand plan" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Expand plan" }));
    await expect.element(screen.getByRole("button", { name: "Collapse plan" })).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Plan actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Save to workspace" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: "/repo", relativePath: "rollout-plan.md" }),
      ),
    );
  });

  it("handles SecretRequestCard reveal toggle, submit error recovery, and decline", async () => {
    const onSubmit = vi
      .fn()
      .mockResolvedValueOnce({ status: "error", message: "Invalid format" })
      .mockResolvedValueOnce({ status: "ok" });

    await using screen = await render(
      <SecretRequestCard
        environmentId={ENV_ID}
        visibility="local"
        item={
          {
            type: "secret_request",
            id: "req-1",
            threadId: "thread-1" as never,
            runId: "run-1" as never,
            label: "API key",
            reason: "Needed for deploy",
            secretStatus: "pending",
          } as never
        }
        onSubmitAnswer={onSubmit}
      />,
    );

    const input = screen.container.querySelector("input") as HTMLInputElement;
    expect(input.type).toBe("password");
    await userEvent.click(screen.getByRole("button", { name: "Show API key" }));
    expect(input.type).toBe("text");

    await userEvent.type(input, "secret-123");
    await userEvent.click(screen.getByRole("button", { name: "Save securely" }));
    await expect.element(screen.getByRole("alert")).toHaveTextContent("Invalid format");
    expect(input.value).toBe("secret-123");

    await userEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("renders LinkRequestCard pending state, machine step wizard, and decline action", async () => {
    const onSubmit = vi.fn().mockResolvedValue({ status: "ok" });

    await using screen = await render(
      <LinkRequestCard
        environmentId={ENV_ID}
        visibility="local"
        canAnswer
        machines={[
          {
            environmentId: EnvironmentId.make("vm-1"),
            label: "Staging VM",
            machine: "linux",
            urls: ["https://staging.example.com"],
            linked: false,
            connected: true,
            connectOnly: false,
          } as never,
        ]}
        item={
          {
            type: "link_request",
            id: "lreq-1",
            threadId: "thread-1" as never,
            runId: "run-1" as never,
            reason: "Needs staging worker",
            linkStatus: "pending",
          } as never
        }
        onSubmitAnswer={onSubmit}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Choose machine…" }));
    const machineOption = screen.getByText("Staging VM");
    await expect.element(machineOption).toBeVisible();
    await userEvent.click(machineOption);
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await expect.element(screen.getByPlaceholder("Paste the code")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await userEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });
});
