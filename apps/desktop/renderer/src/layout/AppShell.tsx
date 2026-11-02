import { useEffect, useState } from "react";
import { MockBanner, Button, Drawer } from "../components";
import { isNarrowLayout } from "../lib/breakpoints";
import { setUiState, useUiState } from "../state/uiStore";
import type { ServerSnapshot } from "../fixtures/snapshot";
import { TopBar } from "./TopBar";
import { LeftNav } from "./LeftNav";
import { InspectorBody } from "./Inspector";

export function AppShell({
  snapshot,
  children,
}: {
  snapshot: ServerSnapshot;
  children: React.ReactNode;
}): React.ReactElement {
  const ui = useUiState();
  const [width, setWidth] = useState(
    () => (typeof window !== "undefined" ? window.innerWidth : 1280),
  );
  const narrow = isNarrowLayout(width);

  useEffect(() => {
    const onResize = (): void => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <MockBanner />
      <TopBar snapshot={snapshot} />
      <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
        <LeftNav />
        <main
          style={{
            flex: 1,
            minWidth: 0,
            overflow: "auto",
            padding: 16,
            background: "var(--ex-color-bg)",
          }}
        >
          {narrow && (
            <div style={{ marginBottom: 8 }}>
              <Button
                variant="ghost"
                onClick={() => setUiState({ inspectorOpen: true })}
                aria-label="打开检查器抽屉"
              >
                打开检查器
              </Button>
            </div>
          )}
          {children}
        </main>
        {!narrow && (
          <aside
            aria-label="检查器"
            style={{
              width: "var(--ex-inspector-width)",
              minWidth: 320,
              maxWidth: 400,
              borderLeft: "1px solid var(--ex-color-border)",
              background: "var(--ex-color-surface)",
              overflow: "auto",
              padding: 12,
              resize: "horizontal",
            }}
          >
            <InspectorBody snapshot={snapshot} />
          </aside>
        )}
      </div>
      {narrow && (
        <Drawer
          open={ui.inspectorOpen}
          title="检查器"
          onClose={() => setUiState({ inspectorOpen: false })}
        >
          <InspectorBody snapshot={snapshot} />
        </Drawer>
      )}
    </div>
  );
}
