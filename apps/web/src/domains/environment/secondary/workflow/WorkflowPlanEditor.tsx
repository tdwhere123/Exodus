import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { selectActiveBots } from "@exodus/client-runtime/bot";
import { grantKey } from "@exodus/client-runtime/protocol/projection";
import { ProjectId, type BotId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import { WorkflowPlan, type WorkflowNode } from "@exodus/contracts/workflow";
import * as Schema from "effect/Schema";
import { evaluateWorkflowTool } from "@exodus/shared/workflowPlan";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useProjects } from "~/environments/entities";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Textarea } from "~/ui/primitives/textarea";
import { WorkflowConfirmation } from "./WorkflowConfirmation";
import { WorkflowGraph } from "./WorkflowGraph";
import { WorkflowStepModel } from "./WorkflowStepModel";

const validPlan = Schema.is(WorkflowPlan);
const decode = Schema.decodeUnknownSync(WorkflowPlan, { onExcessProperty: "error" });
const WORKFLOW_KEY_PATTERN = /^[\p{L}][\p{L}\p{N}_-]{0,47}$/u;

export function readPlan(source: string) {
  try {
    return decode(JSON.parse(source));
  } catch {
    return null;
  }
}

const kinds = ["read", "join", "condition", "wait", "decision", "worker", "output"] as const;
const branch = (node: WorkflowNode) => node.kind === "condition" || node.kind === "decision";

function findWorkflowPlanError(
  plan: WorkflowPlan,
  activeBotIds: ReadonlySet<string>,
  authorizedProjectIds: ReadonlySet<string>,
  gt: ReturnType<typeof useGT>,
): string | null {
  if (!plan.name.trim()) return gt("Name this workflow");
  if (!WORKFLOW_KEY_PATTERN.test(plan.name)) {
    return gt("Start names with a letter and use only letters, numbers, hyphens, or underscores.");
  }
  if (!Number.isInteger(plan.version) || plan.version < 1 || plan.version > 2_147_483_647) {
    return gt("Enter a positive whole-number version.");
  }
  if (plan.nodes.length === 0) return gt("Add at least one step.");
  if (plan.nodes.length > 32) return gt("Keep the workflow to 32 steps or fewer.");

  const seen = new Map<string, WorkflowNode>();
  for (const node of plan.nodes) {
    if (!WORKFLOW_KEY_PATTERN.test(node.id)) {
      return gt(
        "Start names with a letter and use only letters, numbers, hyphens, or underscores.",
      );
    }
    if (node.id === "onEnd") return gt("Reserved step name");
    if (seen.has(node.id)) return gt("Duplicate step name");
    if (node.parameter.length > 4000) return gt("Keep step text under 4000 characters.");
    if (new Set(node.inputs.map((edge) => edge.from)).size !== node.inputs.length) {
      return gt("Duplicate input");
    }
    for (const edge of node.inputs) {
      const parent = seen.get(edge.from);
      if (!parent || parent.kind === "output") {
        return gt("Connect only earlier, non-output steps");
      }
      if (branch(parent) !== (edge.when !== "always")) {
        return gt("Choose a branch for each decision");
      }
    }
    if (node.kind === "wait" && !/^[1-9]\d{0,5}$/.test(node.parameter)) {
      return gt("Enter a positive wait in seconds");
    }
    if ((node.kind === "worker" || node.kind === "decision") && !node.parameter.trim()) {
      return gt("A prompt is required");
    }
    seen.set(node.id, node);
  }
  if (plan.nodes.some((n) => n.kind === "worker") !== (plan.botId !== null)) {
    return gt("Assign a Bot only for Worker steps");
  }
  if (plan.botId !== null && !activeBotIds.has(plan.botId)) {
    return gt("Select an active Bot.");
  }
  if (plan.projectId != null && !authorizedProjectIds.has(plan.projectId))
    return gt("Select an authorized project or use personal work.");
  if (!plan.nodes.some((n) => n.kind === "output")) return gt("Add an output");
  return validPlan(plan) ? null : gt("Invalid workflow configuration.");
}

function formatStepTestError(error: unknown, gt: ReturnType<typeof useGT>): string {
  if (error instanceof SyntaxError) return gt("Invalid JSON");
  if (error instanceof Error && error.message.trim()) {
    return error.message.split("\n")[0] ?? gt("Could not test this step.");
  }
  return gt("Could not test this step.");
}

function WorkflowStepSection({
  plan,
  node,
  index,
  labels,
  sample,
  result,
  onSampleChange,
  onResult,
  onPatch,
}: {
  readonly plan: WorkflowPlan;
  readonly node: WorkflowNode;
  readonly index: number;
  readonly labels: Readonly<Record<WorkflowNode["kind"], string>>;
  readonly sample: string;
  readonly result: string;
  readonly onSampleChange: (value: string) => void;
  readonly onResult: (value: string) => void;
  readonly onPatch: (change: Partial<WorkflowNode>) => void;
}) {
  const gt = useGT();
  return (
    <div className="grid gap-2.5 rounded-(--ex-radius-card) bg-(--ex-surface-subtle) p-3">
      <label>
        {labels[node.kind]}
        <Textarea value={node.parameter} onChange={(e) => onPatch({ parameter: e.target.value })} />
      </label>
      <fieldset>
        <legend>
          <T>Connect inputs</T>
        </legend>
        {plan.nodes
          .slice(0, index)
          .filter((n) => n.kind !== "output")
          .map((n) => (
            <label key={n.id}>
              {n.id}
              <select
                value={node.inputs.find((edge) => edge.from === n.id)?.when ?? ""}
                onChange={(event) => {
                  const when = event.target.value;
                  const inputs = node.inputs.filter((e) => e.from !== n.id);
                  if (when === "yes" || when === "no" || when === "always") {
                    inputs.push({ from: n.id, when });
                  }
                  onPatch({ inputs });
                }}
              >
                <option value="">{gt("None")}</option>
                {branch(n) ? (
                  <>
                    <option value="yes">{gt("Yes")}</option>
                    <option value="no">{gt("No")}</option>
                  </>
                ) : (
                  <option value="always">{gt("Connect")}</option>
                )}
              </select>
            </label>
          ))}
      </fieldset>
      {["read", "join", "condition", "output"].includes(node.kind) && (
        <details className="grid gap-2">
          <summary>
            <T>Test step</T>
          </summary>
          <Textarea
            aria-label={gt("Test input")}
            value={sample}
            onChange={(e) => {
              onSampleChange(e.target.value);
              onResult("");
            }}
          />
          <Button
            size="compact"
            variant="secondary"
            onClick={() => {
              try {
                onResult(JSON.stringify(evaluateWorkflowTool(node, JSON.parse(sample)), null, 2));
              } catch (e) {
                onResult(formatStepTestError(e, gt));
              }
            }}
          >
            <T>Test step</T>
          </Button>
          {result && (
            <pre className="rounded-(--ex-radius-row) bg-(--ex-surface) p-2">{result}</pre>
          )}
        </details>
      )}
    </div>
  );
}

function WorkflowSuggestionSection({
  plan,
  request,
  suggestion,
  state,
  onRequestChange,
  onSuggestionChange,
  onError,
  onPreview,
}: {
  readonly plan: WorkflowPlan;
  readonly request: string;
  readonly suggestion: string;
  readonly state: ReturnType<typeof useExodusDomainProjection>["state"];
  readonly onRequestChange: (value: string) => void;
  readonly onSuggestionChange: (value: string) => void;
  readonly onError: (message: string) => void;
  readonly onPreview: (proposed: WorkflowPlan) => void;
}) {
  const gt = useGT();
  return (
    <details className="grid gap-2 rounded-(--ex-radius-card) bg-(--ex-surface-subtle) p-3">
      <summary>
        <T>Review a Bot suggestion</T>
      </summary>
      <p>
        <T>
          Describe your changes to a Bot with this JSON. Paste its proposed replacement here to
          review before saving.
        </T>
      </p>
      <pre className="rounded-(--ex-radius-row) bg-(--ex-surface) p-2">
        {JSON.stringify(plan, null, 2)}
      </pre>
      <label>
        <T>Describe a workflow or change</T>
        <Textarea value={request} onChange={(e) => onRequestChange(e.target.value)} />
      </label>
      <Button
        variant="secondary"
        size="compact"
        disabled={!request.trim()}
        onClick={() => {
          const store = defaultInteractionTargetStore;
          const id = store.getActiveTarget()?.conversationId;
          const target = id ? state.conversations[id] : null;
          if (!id || target?.kind !== "main" || state.bots[target.botId]?.lifecycle !== "active") {
            onError(gt("Select an active Bot conversation first."));
            return;
          }
          const existing = store.getDraft(id);
          if (
            existing?.text ||
            existing?.attachments.length ||
            existing?.selection ||
            existing?.richDoc
          ) {
            onError(gt("Finish the existing draft first."));
            return;
          }
          store.setDraftText(
            id,
            [
              request,
              gt(
                "Propose a workflow as JSON only. Do not run anything. Return {schema}. Use unique short identifiers starting with a letter, without spaces, integer version, string parameters. Kinds: read (field), join (separator), condition (equals), wait (seconds), decision (question), worker (brief), output (label only, no delivery). Connect earlier ids with when=always or yes/no after condition or decision. Include an output. botId must be null unless using worker. Keep the existing Bot assignment. Current draft:",
                {
                  schema:
                    "{name,version,botId,projectId,nodes:[{id,kind,parameter,inputs:[{from,when}]}]}",
                },
              ),
              gt("Keep the existing project scope; use null for personal work."),
              JSON.stringify(plan),
            ].join("\n"),
          );
          onError(gt("Review the draft in your Bot conversation before sending."));
        }}
      >
        <T>Add request to conversation draft</T>
      </Button>
      <Textarea
        aria-label={gt("Proposed workflow JSON")}
        value={suggestion}
        onChange={(e) => onSuggestionChange(e.target.value)}
      />
      <Button
        size="compact"
        variant="secondary"
        onClick={() => {
          const proposed = readPlan(suggestion);
          if (!proposed) {
            onError(gt("Invalid workflow suggestion"));
            return;
          }
          onPreview(proposed);
        }}
      >
        <T>Preview changes</T>
      </Button>
    </details>
  );
}

function WorkflowStepToolbar({
  plan,
  node,
  index,
  selection,
  labels,
  onInsert,
  onRename,
  onMove,
  onRemove,
}: {
  readonly plan: WorkflowPlan;
  readonly node: WorkflowNode | undefined;
  readonly index: number;
  readonly selection: string;
  readonly labels: Readonly<Record<WorkflowNode["kind"], string>>;
  readonly onInsert: (kind: WorkflowNode["kind"]) => void;
  readonly onRename: (id: string) => void;
  readonly onMove: (from: string, to: string) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { nodes } = plan;
  return (
    <fieldset>
      <label>
        <span className="sr-only">
          <T>Insert step</T>
        </span>
        <select
          value=""
          disabled={nodes.length >= 32}
          onChange={(event) => {
            const kind = kinds.find((k) => k === event.target.value);
            if (kind) onInsert(kind);
          }}
        >
          <option value="">＋ {gt("Insert step")}</option>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {labels[k]}
            </option>
          ))}
        </select>
      </label>
      {node && (
        <>
          <label>
            <T>Step name</T>
            <Input value={node.id} onChange={(e) => onRename(e.target.value)} />
          </label>
          <Button
            size="compact"
            variant="ghost-muted"
            disabled={index === 0}
            onClick={() => onMove(selection, nodes[index - 1]!.id)}
          >
            {gt("Move up")}
          </Button>
          <Button
            size="compact"
            variant="ghost-muted"
            disabled={index === nodes.length - 1}
            onClick={() => onMove(selection, nodes[index + 1]!.id)}
          >
            {gt("Move down")}
          </Button>
          <Button
            size="compact"
            variant="ghost-muted"
            disabled={nodes.some((n) => n.inputs.some((e) => e.from === selection))}
            onClick={onRemove}
          >
            {gt("Remove")}
          </Button>
        </>
      )}
    </fieldset>
  );
}

export function WorkflowPlanEditor({
  environmentId,
  initial,
  disabled,
  onSave,
}: {
  environmentId: EnvironmentId;
  initial: WorkflowPlan | null;
  disabled: boolean;
  onSave: (name: string, source: string) => void;
}) {
  const gt = useGT();
  const state = useExodusDomainProjection(environmentId, ["bots", "conversations", "grants"]).state;
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      project.isScratch !== true &&
      project.archivedAt == null,
  );
  const bots = selectActiveBots(state);
  const activeBotIds = new Set<string>(bots.map((bot) => bot.botId));
  const [request, setRequest] = useState("");
  const [plan, setPlan] = useState<WorkflowPlan>(
    initial
      ? { ...initial, version: initial.version + 1 }
      : {
          name: "",
          version: 1,
          botId: null,
          nodes: [
            {
              id: "review",
              kind: "decision",
              parameter: gt("Continue to the next step?"),
              inputs: [],
            },
            {
              id: "result",
              kind: "output",
              parameter: "",
              inputs: [{ from: "review", when: "yes" }],
            },
          ],
        },
  );
  // A registered local project is readable unless there is an explicit
  // revocation; the server rechecks the effective grant during admission.
  const authorizedProjects = projects.filter(
    (project) =>
      plan.botId !== null && state.grants[grantKey(plan.botId, project.id)]?.status !== "revoked",
  );
  const authorizedProjectIds = new Set<string>(authorizedProjects.map((project) => project.id));
  const [selection, select] = useState(plan.nodes[0]?.id ?? "");
  const [suggestion, setSuggestion] = useState("");
  const [sample, setSample] = useState("{}");
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const { nodes } = plan;
  const node = nodes.find((n) => n.id === selection);
  const index = node ? nodes.indexOf(node) : -1;
  const labels = {
    read: gt("Read field"),
    join: gt("Join with separator"),
    condition: gt("Equals"),
    decision: gt("Ask a question"),
    wait: gt("Wait in seconds"),
    worker: gt("Worker instructions"),
    output: gt("Output label"),
  };
  const update = (next: WorkflowPlan) => {
    setPlan(next);
    setResult("");
    setError("");
  };
  const move = (from: string, to: string) => {
    const a = nodes.findIndex((n) => n.id === from),
      b = nodes.findIndex((n) => n.id === to);
    if (a < 0 || b < 0) return;
    const next = [...nodes];
    next.splice(b, 0, ...next.splice(a, 1));
    if (
      next.some((item, i) =>
        item.inputs.some((e) => !next.slice(0, i).some((p) => p.id === e.from)),
      )
    ) {
      setError(gt("Keep inputs before their consumers."));
      return;
    }
    update({ ...plan, nodes: next });
  };
  const insertStep = (kind: WorkflowNode["kind"]) => {
    const existing = new Set(nodes.map((item) => item.id));
    let count = 1;
    while (existing.has(kind + count)) count++;
    const id = kind + count;
    const inputs =
      node && node.kind !== "output"
        ? [{ from: node.id, when: branch(node) ? ("yes" as const) : ("always" as const) }]
        : [];
    const step = { id, kind, parameter: kind === "wait" ? "60" : "", inputs };
    const output = nodes[index + 1];
    // Extend a simple chain without changing existing branches or joins.
    if (
      node &&
      kind !== "output" &&
      output?.kind === "output" &&
      output.inputs.length === 1 &&
      output.inputs[0]?.from === node.id &&
      output.inputs[0].when === inputs[0]?.when
    ) {
      const next = [...nodes];
      next.splice(index + 1, 1, step, {
        ...output,
        inputs: [{ from: id, when: branch(step) ? "yes" : "always" }],
      });
      update({ ...plan, nodes: next });
    } else update({ ...plan, nodes: [...nodes, step] });
    select(id);
  };
  const valid =
    validPlan(plan) &&
    (!plan.botId || activeBotIds.has(plan.botId)) &&
    (plan.projectId == null || authorizedProjectIds.has(plan.projectId));
  const before = initial?.nodes ?? [];
  const changes = [...new Set([...before, ...nodes].map((n) => n.id))].map((id) => {
    const old = before.find((n) => n.id === id),
      next = nodes.find((n) => n.id === id);
    return JSON.stringify(old) === JSON.stringify(next) ? null : (
      <pre key={id} className="rounded-(--ex-radius-row) bg-(--ex-surface) p-2">
        {old ? "− " + JSON.stringify(old) + "\n" : ""}
        {next ? "+ " + JSON.stringify(next) : ""}
      </pre>
    );
  });
  return (
    <section data-slot="workflow-plan">
      <fieldset>
        <label>
          <T>Workflow name</T>
          <Input
            placeholder={gt("Name this workflow")}
            value={plan.name}
            onChange={(e) => update({ ...plan, name: e.target.value })}
          />
        </label>
        <label>
          <T>Version</T>
          <Input
            type="number"
            min={1}
            value={String(plan.version)}
            onChange={(e) => update({ ...plan, version: Number(e.target.value) })}
          />
        </label>
        <Button size="compact" variant="ghost-muted" onClick={() => setExpanded(!expanded)}>
          {expanded ? gt("Collapse") : gt("Expand canvas")}
        </Button>
        <WorkflowConfirmation
          label={<T>Save version</T>}
          description={gt("Register {name} version {version} without starting it?", {
            name: plan.name,
            version: plan.version,
          })}
          disabled={disabled || !valid}
          onConfirm={() =>
            onSave(
              plan.name + "." + plan.version + ".flow.json",
              JSON.stringify(decode(plan), null, 2),
            )
          }
        />
      </fieldset>
      <p className="text-(color:--ex-text-muted)">
        <T>Select a step to edit it. Drag to arrange steps, or connect them to pass results.</T>
      </p>
      <div data-expanded={expanded}>
        <WorkflowGraph
          nodes={nodes}
          selected={selection}
          onSelect={(id) => {
            select(id);
            setResult("");
          }}
          onPosition={(id, position) =>
            update({ ...plan, nodes: nodes.map((n) => (n.id === id ? { ...n, position } : n)) })
          }
          onConnect={(from, to) => {
            const a = nodes.findIndex((n) => n.id === from),
              b = nodes.findIndex((n) => n.id === to);
            if (a < 0 || b <= a || nodes[b]!.inputs.some((e) => e.from === from)) {
              setError(gt("Keep inputs before their consumers."));
              return;
            }
            update({
              ...plan,
              nodes: nodes.map((n) =>
                n.id === to
                  ? {
                      ...n,
                      inputs: [...n.inputs, { from, when: branch(nodes[a]!) ? "yes" : "always" }],
                    }
                  : n,
              ),
            });
            select(to);
          }}
        />
      </div>
      <WorkflowStepToolbar
        plan={plan}
        node={node}
        index={index}
        selection={selection}
        labels={labels}
        onInsert={insertStep}
        onRename={(id) => {
          if (!node || nodes.some((n) => n.id === id)) return;
          update({
            ...plan,
            nodes: nodes.map((n) =>
              n === node
                ? { ...node, id }
                : {
                    ...n,
                    inputs: n.inputs.map((e) => (e.from === node.id ? { ...e, from: id } : e)),
                  },
            ),
          });
          select(id);
        }}
        onMove={move}
        onRemove={() => {
          if (!node) return;
          update({
            ...plan,
            nodes: nodes.filter((n) => n !== node),
            botId: nodes.some((n) => n !== node && n.kind === "worker") ? plan.botId : null,
            ...(!nodes.some((n) => n !== node && n.kind === "worker") ? { projectId: null } : {}),
          });
          select("");
        }}
      />
      {node && (
        <WorkflowStepSection
          plan={plan}
          node={node}
          index={index}
          labels={labels}
          sample={sample}
          result={result}
          onSampleChange={setSample}
          onResult={setResult}
          onPatch={(change) =>
            update({
              ...plan,
              nodes: nodes.map((item) => (item === node ? { ...item, ...change } : item)),
            })
          }
        />
      )}
      {node?.kind === "worker" && (
        <WorkflowStepModel
          environmentId={environmentId}
          botId={plan.botId}
          selection={node.modelSelection}
          onChange={(selection) => {
            const { modelSelection: _previous, ...rest } = node;
            update({
              ...plan,
              nodes: nodes.map((item) =>
                item === node
                  ? { ...rest, ...(selection ? { modelSelection: selection } : {}) }
                  : item,
              ),
            });
          }}
        />
      )}
      {nodes.some((n) => n.kind === "worker") && (
        <>
          <label>
            <T>Responsible Bot</T>
            <select
              value={plan.botId ?? ""}
              onChange={(e) =>
                update({ ...plan, botId: (e.target.value as BotId) || null, projectId: null })
              }
            >
              <option value="">{gt("None")}</option>
              {bots.map((bot) => (
                <option key={bot.botId} value={bot.botId}>
                  {bot.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <T>Project scope</T>
            <select
              value={plan.projectId ?? ""}
              disabled={plan.botId === null}
              onChange={(event) =>
                update({
                  ...plan,
                  projectId: event.target.value ? ProjectId.make(event.target.value) : null,
                })
              }
            >
              <option value="">{gt("Personal workspace")}</option>
              {plan.projectId != null && !authorizedProjectIds.has(plan.projectId) && (
                <option value={plan.projectId} disabled>
                  {gt("Project unavailable or revoked")}
                </option>
              )}
              {authorizedProjects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
            <T>
              Each Worker receives its inputs and instructions. Project access follows the live
              grant. Five minutes per step.
            </T>
          </label>
        </>
      )}
      <WorkflowSuggestionSection
        plan={plan}
        request={request}
        suggestion={suggestion}
        state={state}
        onRequestChange={setRequest}
        onSuggestionChange={setSuggestion}
        onError={setError}
        onPreview={(proposed) => {
          update(proposed);
          select(proposed.nodes[0]!.id);
        }}
      />
      <details
        open={!!suggestion}
        className="grid gap-2 rounded-(--ex-radius-card) bg-(--ex-surface-subtle) p-3"
      >
        <summary>
          <T>Changes</T>
        </summary>
        <pre className="rounded-(--ex-radius-row) bg-(--ex-surface) p-2">
          {initial?.name} {initial?.version} {initial?.botId} → {plan.name} {plan.version}{" "}
          {plan.botId}
          {"\n"}
          {initial?.projectId ?? gt("Personal workspace")} →{" "}
          {plan.projectId ?? gt("Personal workspace")}
        </pre>
        {changes}
      </details>
      {error && (
        <p
          role="status"
          className="rounded-(--ex-radius-row) bg-(--ex-surface-subtle) px-3 py-2 text-(color:--ex-text)"
        >
          {error}
        </p>
      )}
      <fieldset>
        <Button
          size="compact"
          variant="ghost-muted"
          onClick={() =>
            setError(
              findWorkflowPlanError(plan, activeBotIds, authorizedProjectIds, gt) ??
                gt("Valid workflow"),
            )
          }
        >
          <T>Validate</T>
        </Button>
      </fieldset>
    </section>
  );
}
