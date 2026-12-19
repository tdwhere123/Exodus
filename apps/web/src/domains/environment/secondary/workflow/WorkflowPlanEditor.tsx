import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { selectActiveBots } from "@exodus/client-runtime/bot";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { WorkflowPlan, type WorkflowNode } from "@exodus/contracts/workflow";
import * as Schema from "effect/Schema";
import { evaluateWorkflowTool } from "@exodus/shared/workflowPlan";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useExodusDomainProjection } from "~/environments/exodus";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Textarea } from "~/ui/primitives/textarea";
import { WorkflowConfirmation } from "./WorkflowConfirmation";
import { WorkflowGraph } from "./WorkflowGraph";

const validPlan = Schema.is(WorkflowPlan);
const decode = Schema.decodeUnknownSync(WorkflowPlan, { onExcessProperty: "error" });
export function readPlan(source: string) {
  try {
    return decode(JSON.parse(source));
  } catch {
    return null;
  }
}
const kinds = ["read", "join", "condition", "wait", "decision", "worker", "output"] as const;
const branch = (node: WorkflowNode) => node.kind === "condition" || node.kind === "decision";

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
  const state = useExodusDomainProjection(environmentId, ["bots", "conversations"]).state;
  const bots = selectActiveBots(state);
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
  function update(next: WorkflowPlan) {
    setPlan(next);
    setResult("");
    setError("");
  }
  function patch(change: Partial<WorkflowNode>) {
    update({
      ...plan,
      nodes: nodes.map((item) => (item === node ? { ...item, ...change } : item)),
    });
  }
  function move(from: string, to: string) {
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
  }
  function validate() {
    if (!plan.name.trim()) {
      setError(gt("Name this workflow"));
      return;
    }
    try {
      decode(plan);
      setError(valid ? gt("Valid workflow") : gt("Select an active Bot."));
    } catch (e) {
      setError(String(e));
    }
  }
  const valid = validPlan(plan) && (!plan.botId || bots.some((bot) => bot.botId === plan.botId));
  const before = initial?.nodes ?? [];
  const changes = [...new Set([...before, ...nodes].map((n) => n.id))].map((id) => {
    const old = before.find((n) => n.id === id),
      next = nodes.find((n) => n.id === id);
    return JSON.stringify(old) === JSON.stringify(next) ? null : (
      <pre key={id}>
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
              if (!kind) return;
              const existing = new Set(nodes.map((node) => node.id));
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
              <Input
                value={node.id}
                onChange={(e) => {
                  const id = e.target.value;
                  if (nodes.some((n) => n.id === id)) return;
                  update({
                    ...plan,
                    nodes: nodes.map((n) =>
                      n === node
                        ? { ...node, id }
                        : {
                            ...n,
                            inputs: n.inputs.map((edge) =>
                              edge.from === node.id ? { ...edge, from: id } : edge,
                            ),
                          },
                    ),
                  });
                  select(id);
                }}
              />
            </label>
            <Button
              size="compact"
              variant="ghost-muted"
              disabled={index === 0}
              onClick={() => move(selection, nodes[index - 1]!.id)}
            >
              {gt("Move up")}
            </Button>
            <Button
              size="compact"
              variant="ghost-muted"
              disabled={index === nodes.length - 1}
              onClick={() => move(selection, nodes[index + 1]!.id)}
            >
              {gt("Move down")}
            </Button>
            <Button
              size="compact"
              variant="ghost-muted"
              disabled={nodes.some((n) => n.inputs.some((e) => e.from === selection))}
              onClick={() => {
                update({
                  ...plan,
                  nodes: nodes.filter((n) => n !== node),
                  botId: nodes.some((n) => n !== node && n.kind === "worker") ? plan.botId : null,
                });
                select("");
              }}
            >
              {gt("Remove")}
            </Button>
          </>
        )}
      </fieldset>
      {node && (
        <>
          <label>
            {labels[node.kind]}
            <Textarea
              value={node.parameter}
              onChange={(e) => patch({ parameter: e.target.value })}
            />
          </label>
          <fieldset>
            <legend>
              <T>Connect inputs</T>
            </legend>
            {nodes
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
                      if (when === "yes" || when === "no" || when === "always")
                        inputs.push({ from: n.id, when });
                      patch({ inputs });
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
            <details>
              <summary>
                <T>Test step</T>
              </summary>
              <Textarea
                aria-label={gt("Test input")}
                value={sample}
                onChange={(e) => {
                  setSample(e.target.value);
                  setResult("");
                }}
              />
              <Button
                size="compact"
                variant="secondary"
                onClick={() => {
                  try {
                    setResult(
                      JSON.stringify(evaluateWorkflowTool(node, JSON.parse(sample)), null, 2),
                    );
                  } catch (e) {
                    setResult(String(e));
                  }
                }}
              >
                <T>Test step</T>
              </Button>
              <pre>{result}</pre>
            </details>
          )}
        </>
      )}
      {nodes.some((n) => n.kind === "worker") && (
        <label>
          <T>Responsible Bot</T>
          <select
            value={plan.botId ?? ""}
            onChange={(e) => update({ ...plan, botId: (e.target.value as BotId) || null })}
          >
            <option value="">{gt("None")}</option>
            {bots.map((bot) => (
              <option key={bot.botId} value={bot.botId}>
                {bot.name}
              </option>
            ))}
          </select>
          <T>
            Each Worker receives its inputs and instructions. No project access. Five minutes per
            step.
          </T>
        </label>
      )}
      <details>
        <summary>
          <T>Review a Bot suggestion</T>
        </summary>
        <p>
          <T>
            Describe your changes to a Bot with this JSON. Paste its proposed replacement here to
            review before saving.
          </T>
        </p>
        <pre>{JSON.stringify(plan, null, 2)}</pre>
        <label>
          <T>Describe a workflow or change</T>
          <Textarea value={request} onChange={(e) => setRequest(e.target.value)} />
        </label>
        <Button
          variant="secondary"
          size="compact"
          disabled={!request.trim()}
          onClick={() => {
            const store = defaultInteractionTargetStore;
            const id = store.getActiveTarget()?.conversationId;
            const target = id ? state.conversations[id] : null;
            if (
              !id ||
              target?.kind !== "main" ||
              state.bots[target.botId]?.lifecycle !== "active"
            ) {
              setError(gt("Select an active Bot conversation first."));
              return;
            }
            const existing = store.getDraft(id);
            if (
              existing?.text ||
              existing?.attachments.length ||
              existing?.selection ||
              existing?.richDoc
            ) {
              setError(gt("Finish the existing draft first."));
              return;
            }
            store.setDraftText(
              id,
              [
                request,
                "Propose a workflow as JSON only. Do not run anything. Return {name,version,botId,nodes:[{id,kind,parameter,inputs:[{from,when}]}]}. Use unique short identifiers starting with a letter, without spaces, integer version, string parameters. Kinds: read (field), join (separator), condition (equals), wait (seconds), decision (question), worker (brief), output (label only, no delivery). Connect earlier ids with when=always or yes/no after condition or decision. Include an output. botId must be null unless using worker. Keep the existing Bot assignment. Current draft:",
                JSON.stringify(plan),
              ].join("\n"),
            );
            setError(gt("Review the draft in your Bot conversation before sending."));
          }}
        >
          <T>Add request to conversation draft</T>
        </Button>
        <Textarea
          aria-label={gt("Proposed workflow JSON")}
          value={suggestion}
          onChange={(e) => setSuggestion(e.target.value)}
        />
        <Button
          size="compact"
          variant="secondary"
          onClick={() => {
            const proposed = readPlan(suggestion);
            if (!proposed) {
              setError(gt("Invalid workflow suggestion"));
              return;
            }
            update(proposed);
            select(proposed.nodes[0]!.id);
          }}
        >
          <T>Preview changes</T>
        </Button>
      </details>
      <details open={!!suggestion}>
        <summary>
          <T>Changes</T>
        </summary>
        <pre>
          {initial?.name} {initial?.version} {initial?.botId} → {plan.name} {plan.version}{" "}
          {plan.botId}
        </pre>
        {changes}
      </details>
      {error && <pre role="status">{error}</pre>}
      <fieldset>
        <Button size="compact" variant="ghost-muted" onClick={validate}>
          <T>Validate</T>
        </Button>
      </fieldset>
    </section>
  );
}
