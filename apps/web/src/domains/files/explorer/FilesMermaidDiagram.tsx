import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

interface MermaidLayout {
  readonly width: number;
  readonly height: number;
  readonly rects: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly rx: number;
  }>;
  readonly lines: ReadonlyArray<{
    readonly x1: number;
    readonly y1: number;
    readonly x2: number;
    readonly y2: number;
    readonly dashed: boolean;
  }>;
  readonly texts: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly text: string;
    readonly muted: boolean;
    readonly center: boolean;
  }>;
}

function cleanMermaidLabel(raw: string): string {
  return raw
    .trim()
    .replace(/^["'([{]+/, "")
    .replace(/["')\]}]+$/, "")
    .trim();
}

function parseMermaidNode(raw: string): { readonly id: string; readonly label: string } {
  const token = raw.trim();
  const match =
    /^([A-Za-z0-9_.-]+|\[\*\])\s*(?:\[\[([^\]]*)\]\]|\(\(([^)]*)\)\)|\[([^\]]*)\]|\(([^)]*)\)|\{([^}]*)\})?$/.exec(
      token,
    );
  if (!match) {
    const id = token.replace(/[^A-Za-z0-9_.-]/g, "") || "node";
    return { id, label: cleanMermaidLabel(token) || id };
  }
  const id = match[1]!;
  const label = cleanMermaidLabel(match[2] ?? match[3] ?? match[4] ?? match[5] ?? match[6] ?? id);
  return { id, label: label || (id === "[*]" ? "start/end" : id) };
}

function layoutMermaidDiagram(source: string): MermaidLayout | null {
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.replace(/%%.*$/, "").trim())
    .filter(Boolean);
  const header = lines[0]?.toLowerCase() ?? "";
  if (header.startsWith("sequencediagram")) {
    const actors = new Set<string>();
    const steps: Array<{ from: string; to: string; label: string; dashed: boolean }> = [];
    for (const line of lines.slice(1)) {
      const actorMatch = /^(?:participant|actor)\s+([^\s:]+)(?:\s+as\s+(.+))?$/i.exec(line);
      if (actorMatch) {
        actors.add(cleanMermaidLabel(actorMatch[2] ?? actorMatch[1] ?? ""));
        continue;
      }
      const msgMatch = /^([^\s-]+)\s*(--?>?>|-\.?->?)\s*([^:]+):\s*(.*)$/.exec(line);
      if (msgMatch) {
        const from = cleanMermaidLabel(msgMatch[1]!);
        const to = cleanMermaidLabel(msgMatch[3]!);
        actors.add(from);
        actors.add(to);
        steps.push({
          from,
          to,
          label: cleanMermaidLabel(msgMatch[4] ?? ""),
          dashed: msgMatch[2]!.includes("--"),
        });
      }
    }
    const actorList = [...actors];
    if (actorList.length === 0) return null;
    const width = Math.max(260, actorList.length * 150 + 40);
    const height = Math.max(180, 90 + steps.length * 48);
    return {
      width,
      height,
      rects: actorList.map((_, i) => ({ x: 85 + i * 150 - 56, y: 16, w: 112, h: 32, rx: 6 })),
      lines: [
        ...actorList.map((_, i) => ({
          x1: 85 + i * 150,
          y1: 48,
          x2: 85 + i * 150,
          y2: height - 20,
          dashed: true,
        })),
        ...steps.map((s, i) => ({
          x1: 85 + actorList.indexOf(s.from) * 150,
          y1: 78 + i * 48,
          x2: 85 + actorList.indexOf(s.to) * 150,
          y2: 78 + i * 48,
          dashed: s.dashed,
        })),
      ],
      texts: [
        ...actorList.map((actor, i) => ({
          x: 85 + i * 150,
          y: 36,
          text: actor,
          muted: false,
          center: true,
        })),
        ...steps
          .filter((s) => s.label)
          .map((s, i) => ({
            x: (85 + actorList.indexOf(s.from) * 150 + 85 + actorList.indexOf(s.to) * 150) / 2,
            y: 72 + i * 48,
            text: s.label,
            muted: true,
            center: true,
          })),
      ],
    };
  }
  const isFlow = header.startsWith("flowchart") || header.startsWith("graph");
  const isState = header.startsWith("statediagram");
  if (!isFlow && !isState) return null;
  const horizontal = /\b(?:LR|RL)\b/i.test(lines[0] ?? "");
  const nodes = new Map<string, string>();
  const edges: Array<{ from: string; to: string; label?: string }> = [];
  for (const line of lines.slice(1)) {
    if (/^(?:subgraph|end|classDef|class|style|click|direction)\b/i.test(line)) continue;
    const m = /^(.+?)\s*(?:-->|-\.->|==>|--\s+([^>-]+?)\s+-->|-->\|([^|]+)\|)\s*(.+)$/.exec(line);
    if (m) {
      const left = parseMermaidNode(m[1]!);
      let rightRaw = m[4]!.trim();
      let label = m[2] ?? m[3];
      const stateLabel = isState ? /^([^:]+):\s*(.+)$/.exec(rightRaw) : null;
      if (stateLabel) {
        rightRaw = stateLabel[1]!;
        label = label ?? stateLabel[2];
      }
      const right = parseMermaidNode(rightRaw);
      if (!nodes.has(left.id) || left.label !== left.id) nodes.set(left.id, left.label);
      if (!nodes.has(right.id) || right.label !== right.id) nodes.set(right.id, right.label);
      edges.push({
        from: left.id,
        to: right.id,
        ...(label?.trim() ? { label: cleanMermaidLabel(label) } : {}),
      });
    } else {
      const single = parseMermaidNode(line);
      if (single.id && !nodes.has(single.id)) nodes.set(single.id, single.label);
    }
  }
  if (nodes.size === 0) return null;
  const nodeList = [...nodes.entries()].map(([id, label]) => ({ id, label }));
  const boxW = 148;
  const boxH = 44;
  const pos = new Map<string, { x: number; y: number }>();
  nodeList.forEach((n, i) =>
    pos.set(n.id, { x: horizontal ? 24 + i * 200 : 86, y: horizontal ? 48 : 20 + i * 96 }),
  );
  const layoutLines: Array<{ x1: number; y1: number; x2: number; y2: number; dashed: boolean }> =
    [];
  const edgeTexts: Array<{ x: number; y: number; text: string; muted: boolean; center: boolean }> =
    [];
  for (const edge of edges) {
    const a = pos.get(edge.from);
    const b = pos.get(edge.to);
    if (!a || !b) continue;
    const x1 = horizontal ? a.x + boxW : a.x + boxW / 2;
    const y1 = horizontal ? a.y + boxH / 2 : a.y + boxH;
    const x2 = horizontal ? b.x : b.x + boxW / 2;
    const y2 = horizontal ? b.y + boxH / 2 : b.y;
    layoutLines.push({ x1, y1, x2, y2, dashed: false });
    if (edge.label)
      edgeTexts.push({
        x: (x1 + x2) / 2 + 6,
        y: (y1 + y2) / 2 - 4,
        text: edge.label,
        muted: true,
        center: false,
      });
  }
  return {
    width: horizontal ? Math.max(240, 32 + nodeList.length * 200) : 320,
    height: horizontal ? 140 : Math.max(120, 32 + nodeList.length * 96),
    rects: nodeList.map((n) => ({ ...pos.get(n.id)!, w: boxW, h: boxH, rx: 8 })),
    lines: layoutLines,
    texts: [
      ...nodeList.map((n) => ({
        x: pos.get(n.id)!.x + boxW / 2,
        y: pos.get(n.id)!.y + boxH / 2 + 4,
        text: n.label,
        muted: false,
        center: true,
      })),
      ...edgeTexts,
    ],
  };
}

function readComputedToken(name: string, fallback: string): string {
  if (typeof window === "undefined" || typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function buildMermaidSvgDataUri(layout: MermaidLayout): string {
  const esc = (v: string) =>
    v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const surface = readComputedToken("--ex-surface", "Canvas");
  const border = readComputedToken("--ex-border", "GrayText");
  const text = readComputedToken("--ex-text", "CanvasText");
  const muted = readComputedToken("--ex-text-muted", "GrayText");
  const linesXml = layout.lines
    .map(
      (l) =>
        `<line x1="${l.x1}" y1="${l.y1}" x2="${l.x2}" y2="${l.y2}" stroke="${muted}" stroke-width="1.5"${l.dashed ? ' stroke-dasharray="4 4"' : ""}/>`,
    )
    .join("");
  const rectsXml = layout.rects
    .map(
      (r) =>
        `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${r.rx}" fill="${surface}" stroke="${border}"/>`,
    )
    .join("");
  const textsXml = layout.texts
    .map(
      (t) =>
        `<text x="${t.x}" y="${t.y}"${t.center ? ' text-anchor="middle"' : ""} font-size="${t.muted ? 11 : 12}" fill="${t.muted ? muted : text}">${esc(t.text)}</text>`,
    )
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}">${linesXml}${rectsXml}${textsXml}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function FilesMermaidDiagram({
  source,
  onExpand,
}: {
  readonly source: string;
  readonly onExpand: (src: string) => void;
}): ReactNode {
  const gt = useGT();
  const [viewMode, setViewMode] = useState<"diagram" | "source">("diagram");
  const layout = layoutMermaidDiagram(source);

  return (
    <div
      data-slot="file-mermaid-diagram"
      className="my-3 overflow-hidden rounded-lg border border-(--ex-border) bg-(--ex-surface-subtle)"
    >
      <div className="flex items-center justify-between border-b border-(--ex-border) px-3 py-1.5 text-xs">
        <span className="font-medium text-(--ex-text-muted)">
          <T>Mermaid diagram</T>
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="text-(--ex-text-muted) hover:text-(--ex-text)"
            onClick={() => setViewMode((m) => (m === "diagram" ? "source" : "diagram"))}
          >
            {viewMode === "diagram" ? <T>Source</T> : <T>Diagram</T>}
          </button>
          {layout ? (
            <button
              type="button"
              className="text-(--ex-text-muted) hover:text-(--ex-text)"
              onClick={() => onExpand(buildMermaidSvgDataUri(layout))}
            >
              <T>Expand</T>
            </button>
          ) : null}
        </div>
      </div>
      {viewMode === "source" || !layout ? (
        <pre className="overflow-x-auto p-3 font-mono text-xs text-(--ex-text)">{source}</pre>
      ) : (
        <div className="overflow-x-auto p-3">
          <svg
            role="img"
            aria-label={gt("Mermaid diagram")}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            className="h-auto max-w-full"
          >
            {layout.lines.map((l) => (
              <line
                key={`${l.x1}-${l.y1}-${l.x2}-${l.y2}-${l.dashed}`}
                x1={l.x1}
                y1={l.y1}
                x2={l.x2}
                y2={l.y2}
                stroke="var(--ex-text-muted)"
                strokeWidth="1.5"
                strokeDasharray={l.dashed ? "4 4" : undefined}
              />
            ))}
            {layout.rects.map((r) => (
              <rect
                key={`${r.x}-${r.y}-${r.w}-${r.h}`}
                x={r.x}
                y={r.y}
                width={r.w}
                height={r.h}
                rx={r.rx}
                fill="var(--ex-surface)"
                stroke="var(--ex-border)"
              />
            ))}
            {layout.texts.map((t) => (
              <text
                key={`${t.x}-${t.y}-${t.text}`}
                x={t.x}
                y={t.y}
                textAnchor={t.center ? "middle" : undefined}
                fontSize={t.muted ? "11" : "12"}
                fill={t.muted ? "var(--ex-text-muted)" : "var(--ex-text)"}
              >
                {t.text}
              </text>
            ))}
          </svg>
        </div>
      )}
    </div>
  );
}
