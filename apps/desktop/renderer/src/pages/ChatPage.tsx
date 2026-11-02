import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, List, Panel, StatusChip, TextArea } from "../components";
import { queryKeys } from "../cache/keys";
import { getRuntimeClient } from "../cache/runtimeClient";
import type { ServerSnapshot } from "../fixtures/snapshot";
import { DemoStatePicker } from "./DemoStatePicker";
import { setDraft, setUiState, useUiState } from "../state/uiStore";

const OPTIONS = [
  { key: "default", label: "正常" },
  { key: "queued", label: "排队" },
  { key: "generating", label: "生成中" },
  { key: "disconnected", label: "断开" },
  { key: "reconnecting", label: "重连中" },
  { key: "send-failed", label: "发送失败" },
  { key: "no-permission", label: "无权限" },
];

function roomTone(
  state: string,
): "available" | "busy" | "offline" | "error" | "pending" | "warning" {
  switch (state) {
    case "generating":
      return "busy";
    case "queued":
      return "pending";
    case "disconnected":
      return "offline";
    case "reconnecting":
      return "warning";
    case "send-failed":
    case "no-permission":
      return "error";
    default:
      return "available";
  }
}

export function ChatPage({ snapshot }: { snapshot: ServerSnapshot }): React.ReactElement {
  const ui = useUiState();
  const qc = useQueryClient();
  const client = getRuntimeClient();
  const rooms =
    ui.demoStateKey === "default"
      ? snapshot.rooms
      : snapshot.rooms.filter((r) => r.state === ui.demoStateKey);
  const room = rooms.find((r) => r.id === ui.selectedId) ?? rooms[0] ?? snapshot.rooms[0];
  const roomId = room?.id ?? "room-private";
  const draft = ui.draftByRoom[roomId] ?? "";

  const messagesQuery = useQuery({
    queryKey: queryKeys.roomMessages(roomId),
    queryFn: () => client.listMessages(roomId),
  });

  async function send(): Promise<void> {
    if (!draft.trim() || room?.state === "no-permission") return;
    // Optimistic pending send only — never optimistic approve/success.
    // HTTP shape: POST /v1/biz/rooms/:roomId/messages with requestId (host-bound author).
    await client.postMessage(roomId, {
      requestId: `local-${Date.now()}`,
      content: draft.trim(),
    });
    setDraft(roomId, "");
    await qc.invalidateQueries({ queryKey: queryKeys.roomMessages(roomId) });
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", gap: 12, height: "100%" }}>
      <Panel title="会话（假数据）">
        <DemoStatePicker options={OPTIONS} />
        <List
          label="会话列表"
          selectedId={room?.id ?? null}
          onSelect={(id) => setUiState({ selectedId: id })}
          items={rooms.map((r) => ({
            id: r.id,
            primary: r.title,
            secondary: `${r.kind} · ${r.state}`,
          }))}
        />
      </Panel>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, minHeight: 0 }}>
        <Panel
          title={
            <>
              {room?.title} <Badge>{room?.kind}</Badge>
            </>
          }
          actions={<StatusChip tone={roomTone(room?.state ?? "default")} label={room?.state ?? ""} />}
        >
          <div className="ex-muted" style={{ fontSize: 12 }}>
            收件人：{room?.recipients.join(", ")}
          </div>
          {room?.state === "disconnected" && (
            <p>
              <StatusChip tone="offline" label="已断开" /> SSE 断开 ≠ 任务已停（§18.5）
            </p>
          )}
          {room?.state === "reconnecting" && <StatusChip tone="warning" label="重连中" />}
          {room?.state === "no-permission" && (
            <StatusChip tone="error" label="无权限发送" />
          )}
        </Panel>
        <Panel title="消息">
          <div style={{ maxHeight: 320, overflow: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
            {(messagesQuery.data ?? []).map((m) => {
              const isUser = m.author.startsWith("user:");
              return (
                <article
                  key={m.id}
                  className="ex-wrap-cjk"
                  style={{
                    padding: 8,
                    borderRadius: 8,
                    alignSelf: isUser ? "flex-end" : "flex-start",
                    maxWidth: "85%",
                    background: isUser
                      ? "var(--ex-color-bubble-user)"
                      : "var(--ex-color-bubble-assistant)",
                    color: isUser
                      ? "var(--ex-color-bubble-user-fg)"
                      : "var(--ex-color-bubble-assistant-fg)",
                    border: isUser
                      ? "1px solid transparent"
                      : "1px solid var(--ex-color-border)",
                  }}
                >
                  <header
                    style={{
                      fontSize: 12,
                      opacity: 0.85,
                      color: isUser
                        ? "var(--ex-color-bubble-user-fg)"
                        : "var(--ex-color-text-muted)",
                    }}
                  >
                    {m.author} {m.status ? `· ${m.status}` : ""}
                  </header>
                  {m.quote ? (
                    <blockquote
                      style={{
                        margin: "4px 0",
                        paddingLeft: 8,
                        borderLeft: "3px solid var(--ex-color-border)",
                        opacity: 0.9,
                      }}
                    >
                      {m.quote}
                    </blockquote>
                  ) : null}
                  <div>{m.body}</div>
                  {m.attachment ? <Badge>{m.attachment}</Badge> : null}
                </article>
              );
            })}
          </div>
        </Panel>
        <Panel title="输入（IME 友好）">
          <TextArea
            aria-label="消息输入"
            placeholder={
              room?.state === "no-permission" ? "无权限" : "输入消息… Ctrl/⌘+Enter 发送（假）"
            }
            value={draft}
            disabled={room?.state === "no-permission"}
            onChange={(e) => setDraft(roomId, e.target.value)}
            onSubmitHotkey={() => {
              void send();
            }}
          />
          <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center" }}>
            <Button
              onClick={() => {
                void send();
              }}
              disabled={room?.state === "no-permission" || room?.state === "disconnected"}
            >
              发送（乐观 pending）
            </Button>
            {room?.state === "send-failed" && <StatusChip tone="error" label="上次发送失败" />}
            {room?.state === "queued" && <StatusChip tone="pending" label="消息排队中" />}
            {room?.state === "generating" && <StatusChip tone="busy" label="对方生成中" />}
          </div>
        </Panel>
      </div>
    </div>
  );
}
