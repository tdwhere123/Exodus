import type { WorkflowNode, WorkflowRun, WorkflowStep } from "@exodus/contracts/workflow";
import { expect, it } from "vite-plus/test";
import {
  recordedWorkflowLanes,
  workflowTrackLayout,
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

it("projects a fork, independent chains and a join onto shared time lanes with only recorded edges", () => {
  const node = (
    id: string,
    inputs: string[],
    kind: WorkflowNode["kind"] = "read",
  ): WorkflowNode => ({
    id,
    kind,
    parameter: "",
    inputs: inputs.map((from) => ({ from, when: "always" })),
  });
  const plan = [
    node("collect", []),
    node("research", ["collect"], "worker"),
    node("outline", ["collect"]),
    node("sources", ["research"]),
    node("join", ["sources", "outline"], "join"),
    node("finish", ["join"], "output"),
  ];
  const steps = [
    step("collect", 0, 3, "completed"),
    step("research", 3, 21, "completed"),
    step("outline", 3, 27, "completed"),
    step("sources", 21, 27, "completed"),
    step("join", 27, 29, "completed"),
    step("finish", 29, 31, "completed"),
  ];
  const result = workflowTrackLayout({ ...run, endedAt: t(31) }, steps, plan);
  expect(result.lanes.map((lane) => lane.steps.map((row) => row.step.name))).toEqual([
    ["collect", "join", "finish"],
    ["research", "sources"],
    ["outline"],
  ]);
  expect(result.links.map((link) => [link.fromLane, link.toLane])).toEqual([
    [0, 1],
    [0, 2],
    [1, 1],
    [1, 0],
    [2, 0],
    [0, 0],
  ]);
  const partial = workflowTrackLayout(run, steps.slice(0, 3), plan);
  expect(partial.links).toHaveLength(2);
  expect(partial.lanes.flatMap((lane) => lane.steps.map((row) => row.step.name))).not.toContain(
    "join",
  );
});

it("packs script activity without fabricating its dependency graph", () => {
  const result = workflowTrackLayout(run, [
    step("read", 0, 10, "completed"),
    step("search", 3, 20, "completed"),
    step("write", 20, 26, "completed"),
  ]);
  expect(result.lanes.map((lane) => lane.steps.map((row) => row.step.name))).toEqual([
    ["read", "write"],
    ["search"],
  ]);
  expect(result.links).toEqual([]);
});

it("extends only an observed open interval during a connected live clock", () => {
  const rows = [step("done", 0, 10, "completed"), step("open", 10, null, "running")];
  const layout = recordedWorkflowLanes(run, rows, Date.parse(t(80)));
  expect(layout.observedMs).toBe(Date.parse(t(80)));
  expect(layout.rows[0]?.durationMs).toBe(10000);
  expect(layout.rows[1]).toMatchObject({
    offset: 10 / 80,
    span: 70 / 80,
    open: true,
    durationMs: null,
  });
  expect(
    recordedWorkflowLanes({ ...run, endedAt: t(60) }, rows, Date.parse(t(80))).observedMs,
  ).toBe(Date.parse(t(60)));
});

it("keeps consecutive Worker nodes distinct even when they do not overlap", () => {
  const plan: WorkflowNode[] = [
    { id: "prepare", kind: "read", parameter: "", inputs: [] },
    { id: "first", kind: "worker", parameter: "", inputs: [{ from: "prepare", when: "always" }] },
    { id: "second", kind: "worker", parameter: "", inputs: [{ from: "first", when: "always" }] },
    { id: "deliver", kind: "output", parameter: "", inputs: [{ from: "second", when: "always" }] },
  ];
  const steps = [
    step("prepare", 0, 1, "completed"),
    step("first", 1, 20, "completed"),
    step("second", 20, 40, "completed"),
    step("deliver", 40, 41, "completed"),
  ];
  expect(
    workflowTrackLayout(run, steps, plan).lanes.map((lane) => lane.steps.map((x) => x.step.name)),
  ).toEqual([["prepare", "deliver"], ["first"], ["second"]]);
});

it("keeps the live ruler fixed between extensions and advances the playhead on recorded elapsed time", () => {
  const running = { ...run, updatedAt: t(3) };
  const steps = [step("finished", 0, 2, "completed"), step("active", 2, null, "running")];
  const first = workflowTrackLayout(running, steps, [], Date.parse(t(3)), true);
  const next = workflowTrackLayout(running, steps, [], Date.parse(t(5)), true);
  expect(first.axisMs).toBe(10000);
  expect(next.axisMs).toBe(first.axisMs);
  expect(first.observedFraction).toBe(0.3);
  expect(next.observedFraction).toBe(0.5);
  expect(first.rows[0]?.span).toBe(0.2);
  expect(next.rows[0]?.span).toBe(first.rows[0]?.span);
  expect(next.rows[1]?.span).toBe(0.3);
  const extended = workflowTrackLayout(running, steps, [], Date.parse(t(9)), true);
  expect(extended.axisMs).toBeGreaterThan(next.axisMs);
  expect(extended.observedFraction).toBeLessThan(1);
});

it("uses step timestamps newer than the lifecycle timestamp as the recorded interval lower bound", () => {
  const running = { ...run, updatedAt: t(1) };
  const result = recordedWorkflowLanes(running, [step("new step", 5, null, "running")]);
  expect(result.observedMs).toBe(Date.parse(t(5)));
  expect(result.rows[0]).toMatchObject({ offset: 1, span: 0, open: true });
});
