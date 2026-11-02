import { useMemo, useState } from "react";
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

function isUserAuthor(author: string): boolean {
  return author.startsWith("user:") || author === "user";
}

export function ChatPage({ snapshot }: { snapshot: ServerSnapshot }): React.ReactElement {
  const ui = useUiState();
  const qc = useQueryClient();
  const client = getRuntimeClient();
  const http = client.mode === "http";
  const [sendError, setSendError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  // logicalSessionId for stop — desktop default until deliveries wire Pi sessions.
  const logicalSessionId = "desktop-local-session";

  const roomsQuery = useQuery({
    queryKey: [...queryKeys.snapshot, "rooms"],
    queryFn: () => client.listRooms(),
    enabled: http,
  });

  const rooms = useMemo(() => {
    if (http) {
      return (roomsQuery.data ?? []).map((r) => ({
        id: r.roomId,
        title: r.title || r.roomId,
        kind: r.kind,
        state: r.status || "default",
        recipients: [] as string[],
      }));
    }
    const base =
      ui.demoStateKey === "default"
        ? snapshot.rooms
        : snapshot.rooms.filter((r) => r.state === ui.demoStateKey);
    return base;
  }, [http, roomsQuery.data, snapshot.rooms, ui.demoStateKey]);

  const room = rooms.find((r) => r.id === ui.selectedId) ?? rooms[0];
  const roomId = room?.id ?? (http ? "" : "room-private");
  const draft = ui.draftByRoom[roomId] ?? "";

  const messagesQuery = useQuery({
    queryKey: queryKeys.roomMessages(roomId || "_none"),
    queryFn: () => client.listMessages(roomId),
    enabled: Boolean(roomId),
  });

  async function ensureDefaultRoom(): Promise<string> {
    if (roomId) return roomId;
    const created = await client.ensureRoom({
      roomId: "room.dm.desktop",
      kind: "dm",
      title: "桌面会话",
    });
    setUiState({ selectedId: created.roomId });
    await qc.invalidateQueries({ queryKey: [...queryKeys.snapshot, "rooms"] });
    return created.roomId;
  }

  async function send(): Promise<void> {
    if (!draft.trim()) return;
    if (!http && room?.state === "no-permission") return;
    setSendError(null);
    try {
      const id = http ? await ensureDefaultRoom() : roomId;
      // HTTP: POST /v1/biz/rooms/:roomId/messages (host-bound author).
      // Pi deliveryDeps 未接 → 落库/SSE 可用，无真实模型回答。
      await client.postMessage(id, {
        requestId: `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        content: draft.trim(),
      });
      setDraft(id, "");
      await qc.invalidateQueries({ queryKey: queryKeys.roomMessages(id) });
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err));
    }
  }

  async function stopReply(): Promise<void> {
    setStopping(true);
    try {
      // Session stop only — never process-wide emergency stop.
      await client.stopSession(logicalSessionId);
    } finally {
      setStopping(false);
    }
  }

  const panelTitle = http ? "会话" : "会话（假数据）";

  return (
    <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", gap: 12, height: "100%" }}>
      <Panel title={panelTitle}>
        {!http && <DemoStatePicker options={OPTIONS} />}
        {http && (
          <div style={{ marginBottom: 8 }}>
            <Button
              variant="ghost"
              onClick={() => {
                void (async () => {
                  const created = await client.ensureRoom({
                    roomId: `room.dm.${Date.now()}`,
                    kind: "dm",
                    title: "新会话",
                  });
                  setUiState({ selectedId: created.roomId });
                  await qc.invalidateQueries({ queryKey: [...queryKeys.snapshot, "rooms"] });
                })();
              }}
            >
              新建会话
            </Button>
          </div>
        )}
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
              {room?.title ?? (http ? "（无会话）" : "")} <Badge>{room?.kind}</Badge>
            </>
          }
          actions={
            <StatusChip tone={roomTone(room?.state ?? "default")} label={room?.state ?? ""} />
          }
        >
          {!http && (
            <div className="ex-muted" style={{ fontSize: 12 }}>
              收件人：{room?.recipients.join(", ")}
            </div>
          )}
          {http && (
            <p className="ex-muted" style={{ fontSize: 12, margin: "4px 0" }}>
              SSE 断开 ≠ 任务已停 · stop 走 session cancel（非进程急停）· 无真实模型回答（deliveryDeps 未接）
            </p>
          )}
          {!http && room?.state === "disconnected" && (
            <p>
              <StatusChip tone="offline" label="已断开" /> SSE 断开 ≠ 任务已停（§18.5）
            </p>
          )}
          {!http && room?.state === "reconnecting" && <StatusChip tone="warning" label="重连中" />}
          {!http && room?.state === "no-permission" && (
            <StatusChip tone="error" label="无权限发送" />
          )}
        </Panel>
        <Panel title="消息">
          <div
            style={{
              maxHeight: 320,
              overflow: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            {(messagesQuery.data ?? []).map((m) => {
              const isUser = isUserAuthor(m.author);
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
              !http && room?.state === "no-permission"
                ? "无权限"
                : http
                  ? "输入消息… Ctrl/⌘+Enter 发送"
                  : "输入消息… Ctrl/⌘+Enter 发送（假）"
            }
            value={draft}
            disabled={!http && room?.state === "no-permission"}
            onChange={(e) => setDraft(roomId || "pending", e.target.value)}
            onSubmitHotkey={() => {
              void send();
            }}
          />
          <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <Button
              onClick={() => {
                void send();
              }}
              disabled={!http && (room?.state === "no-permission" || room?.state === "disconnected")}
            >
              {http ? "发送" : "发送（乐观 pending）"}
            </Button>
            {http && (
              <Button variant="ghost" disabled={stopping} onClick={() => void stopReply()}>
                {stopping ? "停止中…" : "停止回复"}
              </Button>
            )}
            {sendError && <StatusChip tone="error" label={sendError} />}
            {!http && room?.state === "send-failed" && (
              <StatusChip tone="error" label="上次发送失败" />
            )}
            {!http && room?.state === "queued" && (
              <StatusChip tone="pending" label="消息排队中" />
            )}
            {!http && room?.state === "generating" && (
              <StatusChip tone="busy" label="对方生成中" />
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}
