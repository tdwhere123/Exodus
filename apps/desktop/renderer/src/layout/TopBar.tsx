import { Button, Input, StatusChip } from "../components";
import { useUiState, setUiState } from "../state/uiStore";
import { applyTheme } from "../lib/theme";
import { getRuntimeClient } from "../cache/runtimeClient";
import type { ServerSnapshot } from "../fixtures/snapshot";

export function TopBar({ snapshot }: { snapshot: ServerSnapshot }): React.ReactElement {
  const ui = useUiState();
  const client = getRuntimeClient();
  const http = client.mode === "http";
  const connected = http ? true : snapshot.presence.serviceConnected;

  return (
    <header
      style={{
        height: "var(--ex-topbar-height)",
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "0 12px",
        borderBottom: "1px solid var(--ex-color-border)",
        background: "var(--ex-color-surface)",
      }}
    >
      <strong style={{ whiteSpace: "nowrap" }}>Exodus</strong>
      <StatusChip
        tone={connected ? "available" : "offline"}
        label={
          http
            ? connected
              ? "Runtime HTTP"
              : "Runtime 断开"
            : connected
              ? "Runtime 已连接（假）"
              : "Runtime 断开（假）"
        }
      />
      <StatusChip
        tone={snapshot.presence.agentAvailability}
        label={`Agent ${snapshot.presence.agentAvailability}`}
      />
      <div style={{ flex: 1, maxWidth: 360 }}>
        <Input
          aria-label="搜索"
          placeholder={http ? "搜索" : "搜索（假数据）"}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
          }}
        />
      </div>
      {/* 紧急停止保留壳位；聊天「停止回复」走 session stop，勿当进程急停 */}
      <Button
        variant="danger"
        aria-label="紧急停止"
        onClick={() => {
          if (http) {
            window.alert(
              "进程级紧急停止未在本页接线。聊天请用「停止回复」（POST /v1/biz/sessions/:id/stop）。勿写进程急停文件。",
            );
          } else {
            window.alert("假数据：紧急停止未接线");
          }
        }}
      >
        紧急停止
      </Button>
      <Button
        variant="ghost"
        aria-label="切换主题"
        onClick={() => {
          const next = ui.theme === "dark" ? "light" : "dark";
          applyTheme(next);
          setUiState({ theme: next });
        }}
      >
        {ui.theme === "dark" ? "浅色" : "深色"}
      </Button>
    </header>
  );
}
