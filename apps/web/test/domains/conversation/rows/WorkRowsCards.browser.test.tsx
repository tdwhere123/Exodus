import "../conversation.test.css";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { render } from "../../../render";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { ProposedPlanCard } from "~/domains/conversation/rows/ProposedPlanCard";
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
});
