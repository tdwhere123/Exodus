import { observeResize } from "~/ui/dom/observeResize";
import { workflowNodeInput } from "@exodus/shared/workflowPlan";
import type { WorkflowNode, WorkflowStep } from "@exodus/contracts/workflow";
import type { Json } from "effect/Schema";
import { T, useGT } from "gt-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  Check,
  Clock,
  Database,
  FileText,
  GitBranch,
  GitMerge,
  Robot,
  User,
  CornersOut,
  CursorClick,
  Minus,
  Plus,
  X,
} from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { WorkflowModelMarks, type WorkflowModelsByStep } from "./WorkflowModelMarks";
import "./workflow-graph.css";

const icons = {
  read: Database,
  join: GitMerge,
  condition: GitBranch,
  decision: User,
  worker: Robot,
  output: FileText,
  wait: Clock,
};
type Point = { x: number; y: number };
type Viewport = Point & { scale: number };
const origin = { x: 0, y: 0, scale: 1 };
const clamp = (n: number) => Math.max(-10000, Math.min(10000, n));
function zoom(view: Viewport, factor: number, point: Point) {
  const scale = Math.max(0.1, Math.min(3, view.scale * factor));
  return {
    scale,
    x: point.x - ((point.x - view.x) * scale) / view.scale,
    y: point.y - ((point.y - view.y) * scale) / view.scale,
  };
}

function layout(nodes: readonly WorkflowNode[]) {
  const ranks = new Map<string, number>();
  const columns: WorkflowNode[][] = [];
  for (const node of nodes) {
    const rank = Math.max(0, ...node.inputs.map((edge) => (ranks.get(edge.from) ?? -1) + 1));
    ranks.set(node.id, rank);
    (columns[rank] ??= []).push(node);
  }
  const points = new Map<string, Point>();
  columns.forEach((col, x) =>
    col.forEach((node, y) =>
      points.set(node.id, node.position ?? { x: x * 198, y: (y - (col.length - 1) / 2) * 166 }),
    ),
  );
  return points;
}

function recordedInputs(
  nodes: readonly WorkflowNode[],
  steps: readonly WorkflowStep[],
  payload: Json | undefined,
) {
  const results = new Map<string, Json>();
  const inputs = new Map<string, Json>();
  for (const node of nodes) {
    const step = steps.find((s) => s.name === node.id);
    if (!step) continue;
    const input = workflowNodeInput(node, payload, results, inputs);
    if (input !== undefined) inputs.set(node.id, input);
    if (step.status !== "completed") continue;
    if (node.kind === "wait") {
      if (input !== undefined) results.set(node.id, input);
    } else if (node.kind === "decision") {
      if (step.result && typeof step.result === "object" && "choice" in step.result)
        results.set(node.id, step.result.choice === "yes");
    } else results.set(node.id, step.result);
  }
  return inputs;
}

export function WorkflowGraph({
  nodes,
  steps,
  models,
  selected,
  onSelect,
  onInspect,
  onPosition,
  payload,
  onConnect,
  questions,
}: {
  questions?: ReadonlyMap<string, React.ReactNode>;
  nodes: readonly WorkflowNode[];
  steps?: readonly WorkflowStep[];
  models?: WorkflowModelsByStep | undefined;
  selected?: string;
  onSelect?: (id: string) => void;
  onInspect?: (id: string) => void;
  onPosition?: (id: string, point: Point) => void;
  payload?: Json | undefined;
  onConnect?: (from: string, to: string) => void;
}) {
  const arrowId = useId();
  const host = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const dragged = useRef(false);
  const gesture = useRef<{
    start: Point;
    node: string | undefined;
    point: Point;
    view: Viewport;
    moved: boolean;
    pointer: number;
  } | null>(null);
  const [view, pan] = useState<Viewport | null>(null);
  const [size, resize] = useState({ width: 0, height: 0 });
  const [moved, move] = useState(new Map<string, Point>());
  const [inspect, setInspect] = useState("");
  const [link, setLink] = useState("");
  const gt = useGT();
  const labels = {
    read: gt("Read field"),
    join: gt("Join with separator"),
    condition: gt("Equals"),
    decision: gt("Ask a question"),
    wait: gt("Wait in seconds"),
    worker: gt("Worker instructions"),
    output: gt("Output label"),
  };
  const states = { running: gt("Running"), completed: gt("Completed"), failed: gt("Failed") };
  const points = layout(nodes);
  for (const [key, p] of moved) if (points.has(key)) points.set(key, p);
  const xs = [...points.values()].map((p) => p.x),
    ys = [...points.values()].map((p) => p.y);
  const x = Math.min(...xs),
    y = Math.min(...ys),
    w = Math.max(...xs) - x + 126,
    h = Math.max(...ys) - y + 104;
  const center = { x: size.width / 2, y: (size.height - 40) / 2 };
  const scale = Math.max(0.03, Math.min(1.2, (size.width - 48) / w, (size.height - 88) / h));
  const fit = points.size
    ? { x: center.x - (x + w / 2) * scale, y: center.y - (y + h / 2) * scale, scale }
    : origin;

  const current =
    steps?.find((s) => s.status === "running") ??
    steps?.find((s) => s.status === "failed") ??
    steps?.at(-1);
  const anchor = points.get(current?.name ?? nodes[0]?.id ?? "");
  const viewport =
    view ??
    (size.width < 530 && anchor
      ? { x: center.x - anchor.x - 63, y: center.y - anchor.y - 52, scale: 1 }
      : fit);
  const previous = useRef<Viewport | null>(null);
  function open(id: string) {
    const point = points.get(id);
    if (!point) return;
    if (previous.current === null) previous.current = viewport;
    const scale = Math.max(0.94, viewport.scale);
    const narrow = size.width <= 525;
    pan({
      scale,
      x: center.x - (narrow ? 0 : 140) - (point.x + 63) * scale,
      y: center.y - (narrow ? size.height * 0.21 : 0) - (point.y + 52) * scale,
    });
    setInspect(id);
    onInspect?.(id);
  }
  const active = nodes.find((n) => n.id === (inspect || selected));
  const detail = steps?.find((s) => s.name === active?.id);
  const input =
    detail && steps ? recordedInputs(nodes, steps, payload).get(detail.name) : undefined;
  const focus = (id: string) => {
    const point = points.get(id);
    if (point) pan({ x: center.x - point.x - 63, y: center.y - point.y - 52, scale: 1 });
  };
  function close() {
    if (previous.current) pan(previous.current);
    previous.current = null;
    setInspect("");
    setLink("");
    onSelect?.("");
    onInspect?.("");
  }
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Fit the canvas to changes in its host pane.
  useEffect(() => {
    const element = host.current!;
    return observeResize(element, () =>
      resize({ width: element.clientWidth, height: element.clientHeight }),
    );
  }, []);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Non-passive wheel events must stay on the canvas while zooming.
  useEffect(() => {
    const element = host.current!;
    const wheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest("aside")) return;
      event.preventDefault();
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.deltaMode &&
        (Math.abs(event.deltaY) < 80 || event.deltaX)
      ) {
        pan({ ...viewport, x: viewport.x - event.deltaX, y: viewport.y - event.deltaY });
        return;
      }
      const box = element.getBoundingClientRect();
      pan(
        zoom(viewport, Math.exp(-event.deltaY * 0.002), {
          x: event.clientX - box.left,
          y: event.clientY - box.top,
        }),
      );
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [viewport]);
  return (
    <div
      ref={host}
      data-slot="workflow-graph"
      tabIndex={0}
      role="group"
      aria-label={gt("Workflow canvas")}
      data-editing={!!onPosition}
      style={{
        backgroundSize: 16 * viewport.scale + "px " + 16 * viewport.scale + "px",
        backgroundPosition: viewport.x + "px " + viewport.y + "px",
      }}
      onKeyDown={(event) => {
        if (event.key === "1" && !(event.target as HTMLElement).closest("aside")) {
          close();
          pan(fit);
          return;
        }
        if (event.key === "Escape") {
          close();
          return;
        }
        if ((event.target as HTMLElement).closest("aside")) return;
        const dx = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0,
          dy = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        if (dx || dy) {
          event.preventDefault();
          pan({ ...viewport, x: viewport.x - dx * 36, y: viewport.y - dy * 36 });
        }
        if (event.key === "+" || event.key === "-")
          pan(zoom(viewport, event.key === "+" ? 1.25 : 0.8, center));
      }}
    >
      <div
        data-slot="workflow-plane"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          if (pointers.current.size > 1) {
            gesture.current = null;
            dragged.current = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            return;
          }
          dragged.current = false;
          const target = (event.target as HTMLElement).closest<HTMLElement>("[data-node]");
          const node = target?.dataset.node;
          gesture.current = {
            pointer: event.pointerId,
            start: { x: event.clientX, y: event.clientY },
            node,
            point: node ? points.get(node)! : origin,
            view: viewport,
            moved: false,
          };
          (target ?? event.currentTarget).setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const contacts = pointers.current;
          const start = contacts.get(event.pointerId);
          if (!start) return;
          contacts.set(event.pointerId, { x: event.clientX, y: event.clientY });
          if (contacts.size === 2) {
            const other = [...contacts.entries()].find(([id]) => id !== event.pointerId)![1];
            const box = event.currentTarget.getBoundingClientRect();
            const factor =
              Math.hypot(event.clientX - other.x, event.clientY - other.y) /
              Math.max(1, Math.hypot(start.x - other.x, start.y - other.y));
            pan(zoom(viewport, factor, { x: other.x - box.left, y: other.y - box.top }));
            return;
          }
          const drag = gesture.current;
          if (!drag || drag.pointer !== event.pointerId) return;
          const dx = event.clientX - drag.start.x,
            dy = event.clientY - drag.start.y;
          if (!drag.moved && Math.hypot(dx, dy) < 4) return;
          drag.moved = true;
          if (!drag.node) {
            pan({ ...drag.view, x: drag.view.x + dx, y: drag.view.y + dy });
            return;
          }
          const point = {
            x: clamp(drag.point.x + dx / drag.view.scale),
            y: clamp(drag.point.y + dy / drag.view.scale),
          };
          pan(drag.view);
          if (onPosition) onPosition(drag.node, point);
          else move(new Map(moved).set(drag.node, point));
        }}
        onPointerCancel={(event) => {
          pointers.current.delete(event.pointerId);
          gesture.current = null;
        }}
        onPointerUp={(event) => {
          pointers.current.delete(event.pointerId);
          const drag = gesture.current;
          if (!drag || drag.pointer !== event.pointerId) return;
          if (!drag.moved && !drag.node) close();
          gesture.current = null;
          dragged.current = drag.moved;
        }}
      >
        <div
          style={{
            transformOrigin: "0 0",
            transform: `translate(${viewport.x}px,${viewport.y}px) scale(${viewport.scale})`,
          }}
        >
          <svg
            aria-hidden="true"
            width="1"
            height="1"
            style={{ overflow: "visible", position: "absolute" }}
          >
            <defs>
              <marker id={arrowId} orient="auto" markerWidth="8" markerHeight="8" refX="7" refY="4">
                <path
                  d="M1 1 7 4 1 7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
              </marker>
            </defs>
            {nodes.flatMap((node) =>
              node.inputs.map((edge) => {
                const a = points.get(edge.from),
                  b = points.get(node.id);
                if (!a || !b) return null;
                const dx = Math.max(32, Math.abs(b.x - a.x - 50) / 2);
                return (
                  <path
                    key={edge.from + ":" + node.id}
                    d={`M${a.x + 88} ${a.y + 30} C${a.x + 88 + dx} ${a.y + 30},${b.x + 33 - dx} ${b.y + 30},${b.x + 33} ${b.y + 30}`}
                    fill="none"
                    markerEnd={`url(#${arrowId})`}
                    stroke="currentColor"
                    strokeLinecap="round"
                    opacity={!steps || steps.some((s) => s.name === node.id) ? 0.45 : 0.12}
                  />
                );
              }),
            )}
          </svg>
          {nodes.map((node) => {
            const p = points.get(node.id)!;
            const step = steps?.find((s) => s.name === node.id);
            const Icon = icons[node.kind];
            return (
              <button
                type="button"
                key={node.id}
                data-node={node.id}
                style={{ left: p.x, top: p.y }}
                aria-pressed={active?.id === node.id}
                data-status={step?.status}
                data-unvisited={!!steps && !step}
                onFocus={(event) => {
                  if (event.target.matches(":focus-visible")) focus(node.id);
                }}
                onClick={(event) => {
                  if (dragged.current && event.detail) return;
                  if (link && onConnect) {
                    onConnect(link, node.id);
                    setLink("");
                  } else if (onSelect) onSelect(node.id);
                  else open(node.id);
                }}
              >
                <i>
                  {node.kind === "worker" && models?.has(node.id) ? (
                    <WorkflowModelMarks evidence={[models.get(node.id)!]} />
                  ) : (
                    <Icon size={23} />
                  )}
                  {step?.status === "completed" && (
                    <Check data-slot="workflow-graph-status" size={13} weight="bold" />
                  )}
                </i>
                <span>
                  {node.inputs
                    .filter((e) => e.when !== "always")
                    .map((e) => (e.when === "yes" ? gt("Yes") : gt("No")) + " → ")}
                  {labels[node.kind]}
                </span>
                <small>
                  {steps ? node.id : node.parameter.trim() || node.id}
                  {!steps && node.parameter.trim() && <span className="sr-only">{node.id}</span>}
                  {steps && (
                    <>
                      {" · "}
                      {step ? states[step.status] : gt("No recorded step")}
                    </>
                  )}
                </small>
              </button>
            );
          })}
        </div>
      </div>
      <div data-slot="workflow-tools">
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("Zoom out")}
          onClick={() => pan(zoom(viewport, 0.8, center))}
        >
          <Minus />
        </Button>
        <Button
          size="compact"
          variant="ghost-muted"
          aria-label={gt("Reset zoom")}
          onClick={() => pan(zoom(viewport, 1 / viewport.scale, center))}
        >
          {Math.round(viewport.scale * 100)}%
        </Button>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("Zoom in")}
          onClick={() => pan(zoom(viewport, 1.25, center))}
        >
          <Plus />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt("Fit workflow")}
          onClick={() => {
            close();
            pan(fit);
          }}
        >
          <CornersOut />
        </Button>
        {questions &&
          [...questions.keys()].map((id) => (
            <Button key={id} size="compact" variant="secondary" onClick={() => open(id)}>
              {id} · {gt("Needs you")}
            </Button>
          ))}
        {current && (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Locate current step")}
            onClick={() => {
              open(current.name);
            }}
          >
            <CursorClick />
          </Button>
        )}
        {onConnect && active && active.kind !== "output" && (
          <Button
            size="compact"
            variant="ghost-muted"
            onClick={() => setLink(link ? "" : active.id)}
          >
            {link ? gt("Choose next step") : gt("Connect")}
          </Button>
        )}
      </div>
      {active && !onSelect && (
        <aside>
          <Button size="icon-xs" variant="ghost-muted" aria-label={gt("Close")} onClick={close}>
            <X />
          </Button>
          <strong>
            {active.id} · {labels[active.kind]}
          </strong>
          {questions?.get(active.id) ?? <pre>{active.parameter}</pre>}
          {steps &&
            !questions?.has(active.id) &&
            (!detail ? (
              <p>
                <T>No recorded step</T>
              </p>
            ) : (
              <>
                <p>
                  {states[detail.status]} · {detail.attempts}×
                </p>
                <pre>{detail.detail}</pre>
                <strong>
                  <T>Input</T>
                </strong>
                <pre>
                  {input === undefined ? gt("Unavailable") : JSON.stringify(input, null, 2)}
                </pre>
                <strong>
                  <T>Output</T>
                </strong>
                <pre>
                  {detail.status === "completed"
                    ? JSON.stringify(detail.result, null, 2)
                    : gt("Unavailable")}
                  {detail.said}
                </pre>
              </>
            ))}
        </aside>
      )}
    </div>
  );
}
