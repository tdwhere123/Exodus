import type { WorkflowRun, WorkflowStep } from "@exodus/contracts/workflow";
import { expect, it } from "vite-plus/test";
import {
  recordedWorkflowLanes,
  workflowDisplayTitle,
} from "~/domains/environment/secondary/workflow/workflowLanes";

const t = (seconds: number) => new Date(Date.UTC(2026, 11, 31, 0, 0, seconds)).toISOString();
const run: WorkflowRun = {
  runId: "r",
  workflow: "review",
  version: 1,
  title: "Review",
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: t(0),
  updatedAt: t(60),
  endedAt: null,
};
const step = (
  name: string,
  start: number,
  end: number | null,
  status: WorkflowStep["status"],
): WorkflowStep => ({
  name,
  kind: "step",
  status,
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: t(start),
  endedAt: end === null ? null : t(end),
});
it("keeps real overlapping intervals and stops open steps at the last reported observation", () => {
  const layout = recordedWorkflowLanes(run, [
    step("late", 30, null, "running"),
    step("earlier", 10, 40, "completed"),
  ]);
  expect(layout.rows.map((x) => x.step.name)).toEqual(["earlier", "late"]);
  expect(layout.rows[0]).toMatchObject({
    offset: 10 / 60,
    span: 30 / 60,
    durationMs: 30000,
    open: false,
  });
  expect(layout.rows[1]).toMatchObject({
    offset: 30 / 60,
    span: 30 / 60,
    durationMs: null,
    open: true,
  });
  expect(layout.observedMs).toBe(Date.parse(t(60)));
});
it("does not fabricate timing when a terminal step omits its end or an interval is invalid", () => {
  const layout = recordedWorkflowLanes(run, [
    step("missing", 1, null, "failed"),
    step("invalid", 25, 10, "completed"),
  ]);
  for (const lane of layout.rows)
    expect(lane).toMatchObject({ offset: null, span: null, durationMs: null, open: false });
});

it("hides only the runtime-generated UUID suffix from a manual workflow title", () => {
  expect(
    workflowDisplayTitle({ ...run, title: "review fb9c1a90-74b7-43b4-827c-abf295013070" }),
  ).toBe("review");
  expect(workflowDisplayTitle({ ...run, title: "review pr-1" })).toBe("review pr-1");
  expect(workflowDisplayTitle({ ...run, title: "Review the new production build" })).toBe(
    "Review the new production build",
  );
});
