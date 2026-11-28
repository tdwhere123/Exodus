import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { msg, T, useGT } from "gt-react";
import { useState } from "react";

import { NEIGHBOR_AVATARS } from "~/assets/avatars/avatarCatalog";
import { m } from "~/i18n/messages";
import {
  Bell,
  ChatCircle,
  CircleNotch,
  File,
  Gear,
  House,
  Layout,
  PushPin,
  Robot,
  TerminalWindow,
  UsersThree,
  WarningCircle,
} from "~/ui/icons";
import { ExodusShell } from "../shell/ExodusShell";
import { createSpaceStore } from "../space/spaceStore";
import { createViewRegistry, defineViewManifest, type ViewProps } from "../space/viewRegistry";
import type { ExhibitRenderContext, GalleryExhibit } from "./galleryRegistry";

const DEMO_PROJECT_ID = "exodus-demo" as ProjectId;

function DemoContactsView({ visible }: ViewProps<"contacts">) {
  const gt = useGT();
  return (
    <div style={{ padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ fontSize: "var(--ex-text-micro)", color: "var(--ex-text-muted)" }}>
        {visible ? gt("Active") : gt("Background")}
      </div>
      {NEIGHBOR_AVATARS.slice(0, 4).map((neighbor) => (
        <div
          key={neighbor.id}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "4px 6px",
            borderRadius: "var(--ex-radius-control)",
            backgroundColor: "var(--ex-surface)",
            border: "1px solid var(--ex-border)",
          }}
        >
          <img
            src={neighbor.headshot.src}
            alt={neighbor.displayName}
            width={22}
            height={22}
            style={{ objectFit: "contain" }}
          />
          <span style={{ fontSize: "var(--ex-text-caption)", fontWeight: 500 }}>
            {neighbor.displayName}
          </span>
        </div>
      ))}
    </div>
  );
}

function DemoConversationView({ resource, visible }: ViewProps<"conversation">) {
  const gt = useGT();
  return (
    <div
      style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10, overflowY: "auto" }}
    >
      <div style={{ fontSize: "var(--ex-text-title)", fontWeight: 600 }}>
        {gt("Conversation {id}", { id: resource.conversationId })}
      </div>
      <div style={{ fontSize: "var(--ex-text-caption)", color: "var(--ex-text-muted)" }}>
        {visible ? gt("Timeline visible and hydrated") : gt("Timeline parked")}
      </div>
      <div
        style={{
          padding: 12,
          borderRadius: "var(--ex-radius-card)",
          backgroundColor: "var(--ex-bubble-user)",
          fontSize: "var(--ex-text-body)",
          lineHeight: "var(--ex-leading-body)",
        }}
      >
        <T>Keep conversation layouts decoupled from message payloads and execution state.</T>
      </div>
    </div>
  );
}

function DemoFileView({ resource }: ViewProps<"file">) {
  const gt = useGT();
  return (
    <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontSize: "var(--ex-text-section)", fontWeight: 600 }}>{resource.path}</div>
      <div style={{ fontSize: "var(--ex-text-caption)", color: "var(--ex-text-muted)" }}>
        {gt("Project {project}", { project: resource.projectId })}
      </div>
      <pre
        style={{
          margin: 0,
          padding: 12,
          borderRadius: "var(--ex-radius-row)",
          backgroundColor: "var(--ex-code-bg)",
          fontFamily: "var(--ex-font-mono)",
          fontSize: "var(--ex-text-caption)",
        }}
      >
        {"export const layoutVersion = 1;"}
      </pre>
    </div>
  );
}

function DemoTerminalView({ resource }: ViewProps<"terminal">) {
  const gt = useGT();
  return (
    <div
      style={{ padding: 16, fontFamily: "var(--ex-font-mono)", fontSize: "var(--ex-text-caption)" }}
    >
      {gt("Terminal session {id} ready", { id: resource.terminalId })}
    </div>
  );
}

function DemoAttentionView() {
  return (
    <div style={{ padding: 16, fontSize: "var(--ex-text-caption)" }}>
      <T>Pending human approvals appear here when waiting.</T>
    </div>
  );
}

function createDemoRegistry() {
  return createViewRegistry([
    defineViewManifest({
      kind: "contacts",
      domain: "relations",
      title: () => m(msg("Contacts")),
      icon: UsersThree,
      containers: ["navigation"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      singleton: true,
      keepAlive: true,
      load: () => Promise.resolve({ default: DemoContactsView }),
      defaultEnabled: true,
      disableable: false,
    }),
    defineViewManifest({
      kind: "conversation",
      domain: "conversation",
      title: (ref) => m(msg("Conversation {id}", { id: ref.conversationId })),
      icon: ChatCircle,
      containers: ["activity"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: () => Promise.resolve({ default: DemoConversationView }),
      defaultEnabled: true,
      disableable: false,
    }),
    defineViewManifest({
      kind: "file",
      domain: "files",
      title: (ref) => ref.path,
      icon: File,
      containers: ["resources", "sheet", "focus"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: () => Promise.resolve({ default: DemoFileView }),
      defaultEnabled: true,
      disableable: true,
    }),
    defineViewManifest({
      kind: "terminal",
      domain: "environment",
      title: (ref) => m(msg("Terminal {id}", { id: ref.terminalId })),
      icon: TerminalWindow,
      containers: ["resources", "sheet", "focus"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: () => Promise.resolve({ default: DemoTerminalView }),
      defaultEnabled: false,
      disableable: true,
    }),
    defineViewManifest({
      kind: "attention",
      domain: "work",
      title: () => m(msg("Pending items")),
      icon: WarningCircle,
      containers: ["resources", "sheet"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      singleton: true,
      load: () => Promise.resolve({ default: DemoAttentionView }),
      defaultEnabled: true,
      disableable: true,
    }),
  ]);
}

function ExhibitStateBanner({ state }: { readonly state: ExhibitRenderContext["state"] }) {
  if (state === "loading") {
    return (
      <div data-ex-empty-slot="" role="status">
        <CircleNotch size={22} weight="regular" aria-hidden="true" />
        <span>
          <T>Loading exhibit preview...</T>
        </span>
      </div>
    );
  }
  if (state === "empty") {
    return (
      <div data-ex-empty-slot="">
        <Layout size={26} weight="thin" aria-hidden="true" />
        <span>
          <T>No items in empty state preview.</T>
        </span>
      </div>
    );
  }
  if (state === "error") {
    return (
      <div data-ex-empty-slot="" role="alert">
        <WarningCircle size={24} weight="regular" aria-hidden="true" />
        <span>
          <T>Preview encountered a simulated error state.</T>
        </span>
      </div>
    );
  }
  return null;
}

function ShellSpaceExhibit({ state, theme }: ExhibitRenderContext) {
  const gt = useGT();
  const [store] = useState(() => createSpaceStore({ storage: null, persistDebounceMs: 0 }));
  const [registry] = useState(() => createDemoRegistry());
  const [pendingCount, setPendingCount] = useState(state === "interactive" ? 2 : 0);
  const [settingsOpen, setSettingsOpen] = useState(false);

  if (state === "loading" || state === "empty" || state === "error") {
    return <ExhibitStateBanner state={state} />;
  }

  return (
    <>
      <div data-ex-gallery-action-row="">
        <button
          type="button"
          data-ex-button=""
          onClick={() =>
            store.openResourceInTemporaryLayer(
              { kind: "file", projectId: DEMO_PROJECT_ID, path: "src/space/spaceLayout.ts" },
              { label: gt("Inspect spaceLayout.ts") },
            )
          }
        >
          <File size={14} weight="regular" aria-hidden="true" />
          <T>Push file layer</T>
        </button>
        <button
          type="button"
          data-ex-button=""
          onClick={() =>
            store.openResourceInTemporaryLayer(
              { kind: "terminal", terminalId: "term-1" },
              { label: gt("Disabled terminal") },
            )
          }
        >
          <TerminalWindow size={14} weight="regular" aria-hidden="true" />
          <T>Open disabled terminal</T>
        </button>
        <button
          type="button"
          data-ex-button=""
          onClick={() => setPendingCount((count) => (count === 0 ? 3 : 0))}
        >
          <PushPin size={14} weight="regular" aria-hidden="true" />
          {pendingCount === 0 ? <T>Show 3 pending</T> : <T>Clear pending</T>}
        </button>
      </div>

      <div data-ex-shell-stage="">
        <ExodusShell
          theme={theme}
          store={store}
          registry={registry}
          pendingCount={pendingCount}
          settingsOpen={settingsOpen}
          onSettingsOpenChange={setSettingsOpen}
          renderSettingsOverlay={() => (
            <div style={{ fontSize: "var(--ex-text-caption)", color: "var(--ex-text-muted)" }}>
              <T>Shell settings overlay slot</T>
            </div>
          )}
        />
      </div>
    </>
  );
}

function NeighborAvatarsExhibit({ state }: ExhibitRenderContext) {
  const gt = useGT();
  const [selectedId, setSelectedId] = useState<string>(NEIGHBOR_AVATARS[0]!.id);

  if (state === "loading" || state === "empty" || state === "error") {
    return <ExhibitStateBanner state={state} />;
  }

  return (
    <div data-ex-avatar-grid="">
      {NEIGHBOR_AVATARS.map((neighbor) => {
        const isSelected = state === "interactive" && selectedId === neighbor.id;
        return (
          <button
            key={neighbor.id}
            type="button"
            data-ex-avatar-tile=""
            data-selected={isSelected ? "true" : "false"}
            onClick={() => setSelectedId(neighbor.id)}
          >
            {/* oxlint-disable-next-line shadcn/no-unknown-classes -- avatar stage utility defined in apps/web/src/ui/tokens.css */}
            <div className="ex-avatar-stage" data-ex-avatar-pair="">
              <img
                src={neighbor.headshot.src}
                alt={gt("{name} headshot", { name: neighbor.displayName })}
                width={52}
                height={68}
                style={{ objectFit: "contain" }}
              />
              <img
                src={neighbor.halfBody.src}
                alt={gt("{name} half body", { name: neighbor.displayName })}
                width={64}
                height={96}
                style={{ objectFit: "contain" }}
              />
            </div>
            <div data-ex-avatar-meta="">
              <strong>{neighbor.displayName}</strong>
              <span>{neighbor.generation}</span>
            </div>
          </button>
        );
      })}
    </div>
  );
}

const SAMPLE_CJK_PROSE =
  "书房纸面保持克制与呼吸留白，长对话正文从悬浮毛玻璃下方自然滑过。数字始终等宽对齐，中文排版不使用斜体，静态卡片仅保留 1px 细线轮廓与纯色阅读表面。";

function TypographyAndGlassExhibit({ state }: ExhibitRenderContext) {
  const gt = useGT();
  const [pinnedFilter, setPinnedFilter] = useState(false);

  if (state === "loading" || state === "empty" || state === "error") {
    return <ExhibitStateBanner state={state} />;
  }

  const scaleRows = [
    {
      name: "display",
      sizeVar: "--ex-text-display",
      leadingVar: "--ex-leading-display",
      weight: 600,
      sample: gt("Study Workspace"),
    },
    {
      name: "title",
      sizeVar: "--ex-text-title",
      leadingVar: "--ex-leading-title",
      weight: 600,
      sample: gt("Neighbor Conversation Header"),
    },
    {
      name: "section",
      sizeVar: "--ex-text-section",
      leadingVar: "--ex-leading-section",
      weight: 600,
      sample: gt("Space Composition"),
    },
    {
      name: "body",
      sizeVar: "--ex-text-body",
      leadingVar: "--ex-leading-body",
      weight: 400,
      sample: gt("Clean readable body prose with tabular numbers 0123456789."),
    },
    {
      name: "caption",
      sizeVar: "--ex-text-caption",
      leadingVar: "--ex-leading-caption",
      weight: 500,
      sample: gt("File list item and secondary timestamp 10:42"),
    },
    {
      name: "micro",
      sizeVar: "--ex-text-micro",
      leadingVar: "--ex-leading-micro",
      weight: 500,
      sample: gt("TAB BADGE 42"),
    },
  ] as const;

  const iconSwatches = [
    { label: gt("nav / regular"), render: <UsersThree size={16} weight="regular" /> },
    { label: gt("duotone"), render: <House size={16} weight="duotone" /> },
    { label: gt("active / fill"), render: <ChatCircle size={16} weight="fill" /> },
    { label: gt("meta / light"), render: <Gear size={14} weight="light" /> },
    { label: gt("empty / thin"), render: <Robot size={20} weight="thin" /> },
    { label: gt("warning"), render: <Bell size={16} weight="regular" /> },
  ] as const;

  return (
    <>
      <div data-ex-type-scale="">
        {scaleRows.map((row) => (
          <div key={row.name} data-ex-type-row="">
            <span
              style={{
                fontSize: `var(${row.sizeVar})`,
                lineHeight: `var(${row.leadingVar})`,
                fontWeight: row.weight,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {row.sample}
            </span>
            <span data-ex-type-meta="">{row.name}</span>
          </div>
        ))}
      </div>

      <div data-ex-icon-grid="">
        {iconSwatches.map((swatch) => (
          <span key={swatch.label} data-ex-icon-chip="">
            {swatch.render}
            <span>{swatch.label}</span>
          </span>
        ))}
      </div>

      <div data-ex-glass-stage="">
        {/* oxlint-disable-next-line shadcn/no-unknown-classes -- scroll fade utility defined in apps/web/src/ui/tokens.css */}
        <div className="ex-scroll-fade" data-ex-glass-scroll-fade="" />
        <div data-ex-glass-scroll="">
          <p style={{ marginTop: 0 }}>{SAMPLE_CJK_PROSE}</p>
          <p>
            <T>
              Floating surfaces layer over scrollable bilingual prose with frosted glass optics and
              1px border hairlines.
            </T>
          </p>
          <p>{SAMPLE_CJK_PROSE}</p>
          <p style={{ fontVariantNumeric: "tabular-nums" }}>
            <T>{"1,024 lines · 420px center floor · 280px resource minimum"}</T>
          </p>
        </div>

        {/* oxlint-disable-next-line shadcn/no-unknown-classes -- dropdown glass utility defined in apps/web/src/ui/tokens.css */}
        <div className="ex-dropdown-glass" data-ex-glass-dropdown="">
          <T>Floating glass menu surface</T>
        </div>

        {/* oxlint-disable-next-line shadcn/no-unknown-classes -- surface glass utility defined in apps/web/src/ui/tokens.css */}
        <div className="ex-surface-glass" data-ex-glass-floating-card="">
          <span style={{ fontSize: "var(--ex-text-caption)" }}>
            <T>Frosted floating composer bar</T>
          </span>
          <button
            type="button"
            data-ex-button={pinnedFilter ? "primary" : undefined}
            onClick={() => setPinnedFilter((value) => !value)}
          >
            <PushPin size={13} weight={pinnedFilter ? "fill" : "regular"} aria-hidden="true" />
            {pinnedFilter ? <T>Pinned</T> : <T>Pin surface</T>}
          </button>
        </div>
      </div>
    </>
  );
}

export const FOUNDATION_EXHIBITS: readonly GalleryExhibit[] = [
  {
    id: "shell-space-skeleton",
    title: m(msg("Space & Shell Skeleton")),
    domain: "shell",
    description: m(
      msg("Space lifecycle, temporary layer stack, resizable panels, and disabled resource cards."),
    ),
    render: (ctx) => <ShellSpaceExhibit {...ctx} />,
  },
  {
    id: "neighbor-avatars",
    title: m(msg("12-Neighbor Transparent WebP Gallery")),
    domain: "relations",
    description: m(
      msg("All 12 headshot and half-body transparent WebP sprites staged over theme backdrops."),
    ),
    render: (ctx) => <NeighborAvatarsExhibit {...ctx} />,
  },
  {
    id: "typography-icons-glass",
    title: m(msg("Typography, Icons & Frosted Glass")),
    domain: "ui",
    description: m(
      msg(
        "6-step typography scale, tabular numerals, Phosphor weights, and frosted glass surfaces.",
      ),
    ),
    render: (ctx) => <TypographyAndGlassExhibit {...ctx} />,
  },
];
