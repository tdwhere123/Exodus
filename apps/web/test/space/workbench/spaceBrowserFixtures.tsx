import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { useState } from "react";
import { vi } from "vite-plus/test";
import { mainId } from "../../domains/conversation/conversationWorkspace.test-fixtures";
import { ChatCircle, File, TerminalWindow, UsersThree } from "~/ui/icons";
import { createSpaceStore } from "~/space/spaceStore";
import { defineViewManifest, type ViewProps } from "~/space/viewRegistry";

function TestContactsView() {
  return <div data-testid="nav-contacts">Contacts list</div>;
}

function TestConversationView({ resource, visible }: ViewProps<"conversation">) {
  const [draft, setDraft] = useState("");
  return (
    <div
      data-testid={`conv-view-${resource.conversationId}`}
      data-visible={visible ? "true" : "false"}
      style={{ display: "flex", flexDirection: "column", height: "100%", padding: 12, gap: 8 }}
    >
      {resource.conversationId === mainId && (
        <header data-slot="conversation-header" data-subject-kind="bot" data-companion-island="">
          Mira
        </header>
      )}
      <input
        aria-label={`Draft ${resource.conversationId}`}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div
        data-testid={`conv-scroll-${resource.conversationId}`}
        style={{ height: 180, overflowY: "auto", border: "1px solid var(--ex-border)" }}
      >
        <div style={{ height: 1200 }}>{`Conversation ${resource.conversationId}`}</div>
      </div>
    </div>
  );
}

function TestFileView({ resource }: ViewProps<"file">) {
  const [reading, setReading] = useState(false);
  return (
    <div
      data-testid={`file-scroll-${resource.path}`}
      style={{ height: 180, overflowY: "auto", padding: 12 }}
    >
      <button
        type="button"
        onClick={() => setReading(true)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && reading) {
            event.preventDefault();
            setReading(false);
          }
        }}
      >
        {reading ? "Reading detail" : "Browse details"}
      </button>
      <div style={{ height: 1000 }}>{resource.path}</div>
    </div>
  );
}

export function TestLazyTerminalView({ resource }: ViewProps<"terminal">) {
  return (
    <div data-testid={`loaded-terminal-${resource.terminalId}`}>
      <input aria-label="Terminal input" />
      <div data-testid="terminal-scroll" style={{ height: 100, overflowY: "auto" }}>
        <div style={{ height: 900 }}>{resource.terminalId}</div>
      </div>
    </div>
  );
}

export function createDisposableSpaceStore(viewManifests = testViewManifests()) {
  const store = createSpaceStore({ storage: null, persistDebounceMs: 0, viewManifests });
  return {
    store,
    [Symbol.dispose]: () => {
      store.dispose();
    },
  };
}

export function testViewManifests(
  terminalLoadSpy = vi.fn(async () => ({ default: TestLazyTerminalView })),
) {
  return [
    defineViewManifest({
      kind: "contacts",
      domain: "relations",
      title: () => "Contacts",
      icon: UsersThree,
      containers: ["navigation"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      singleton: true,
      keepAlive: true,
      load: () => Promise.resolve({ default: TestContactsView }),
      defaultEnabled: true,
      disableable: false,
    }),
    defineViewManifest({
      kind: "conversation",
      domain: "conversation",
      title: (ref) => `Conv ${ref.conversationId}`,
      icon: ChatCircle,
      containers: ["activity"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: () => Promise.resolve({ default: TestConversationView }),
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
      load: () => Promise.resolve({ default: TestFileView }),
      defaultEnabled: true,
      disableable: true,
    }),
    defineViewManifest({
      kind: "terminal",
      domain: "environment",
      title: (ref) => ref.terminalId,
      icon: TerminalWindow,
      containers: ["resources", "sheet", "focus"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: terminalLoadSpy,
      defaultEnabled: false,
      disableable: true,
    }),
  ];
}

export function fullViewportContainer() {
  const container = document.createElement("div");
  container.style.width = "100vw";
  container.style.height = "100vh";
  return container;
}
