import { useGT } from "gt-react-native";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import IconArrowUp from "@tabler/icons-react-native/IconArrowUp";
import IconPlayerPlayFilled from "@tabler/icons-react-native/IconPlayerPlayFilled";
import IconPlayerStopFilled from "@tabler/icons-react-native/IconPlayerStopFilled";
import IconRefresh from "@tabler/icons-react-native/IconRefresh";
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { uuidv4 } from "../../lib/uuid";
import { useProjects } from "../../state/entities";
import { useEnvironmentThread } from "../../state/threads";
import {
  controlRun,
  mainAccess,
  mainView,
  roomView,
  type Contact,
  type SendTarget,
} from "./connectModel";
import { styles, useConnectStyle } from "./ConnectStyle";
import { ConnectTimeline } from "./ConnectTimeline";
import type { useConnectDrafts } from "./useConnectDrafts";

interface ConversationProps {
  readonly environmentId: EnvironmentId;
  readonly contact: Contact;
  readonly canOperate: boolean;
  readonly state: DomainProjectionState;
  readonly editor: ReturnType<ReturnType<typeof useConnectDrafts>>;
}

export function ConnectConversation({
  state,
  environmentId,
  contact,
  canOperate,
  editor,
}: ConversationProps) {
  const { colors, fontSize } = useConnectStyle();
  const gt = useGT();
  const projects = useProjects();
  const access =
    contact.kind === "main" ? mainAccess(state, environmentId, contact.id, projects) : null;
  const binding = access?.binding;
  const thread = useEnvironmentThread(environmentId, binding?.threadId ?? null);
  const main = mainView(thread);
  const room = contact.kind === "room" ? roomView(state, contact.id) : null;
  const { draft, edit, submit } = editor;
  const recipient = room?.members.find((member) => member.botId === draft.recipient);
  const target: SendTarget =
    contact.kind === "main"
      ? { kind: "main", botId: contact.id, expectedVersion: binding?.version ?? null }
      : { kind: "room", roomId: contact.id, recipient: draft.recipient };
  const unavailable = () => {
    if (!canOperate) return gt("This device has read-only access");
    if (room && !(draft.recipient ? recipient : room.coordinator)) {
      return gt("Choose an available recipient");
    }
    if (access && !access.eligible) {
      if (access.reason === "model_unready") return gt("Set up the model on your computer");
      if (access.reason === "project_grant_required")
        return gt("Check project access on your computer");
      return gt("Conversation unavailable. Check your computer.");
    }
    if (binding && !main.live)
      return main.failed
        ? gt("Couldn’t load this conversation. Check the connection.")
        : gt("Syncing conversation…");
    return null;
  };
  const blocked = unavailable();
  const sending = draft.status === "sending";
  const retry = draft.retry !== undefined;
  const stopping = main.stop !== null;
  const control = contact.kind === "main" && (stopping || main.pauseVersion !== null);
  const enabled =
    canOperate && !sending && (control || (!blocked && !!draft.text.trim() && !main.running));
  const reason = () => {
    if (draft.status === "controlError")
      return gt("Action not confirmed. Check the current progress.");
    if (draft.status === "rejected") return gt("Not sent. Your draft is still here.");
    if (retry) return gt("Send unconfirmed. Retry the same request.");
    if (blocked) return blocked;
    if (main.pending) return gt("Waiting for your input on the computer");
    if (stopping || main.running) return gt("Working…");
    if (main.pauseVersion !== null) return gt("Conversation queue paused");
    if (main.queued) return gt("Message queued");
    return null;
  };
  const feedback = reason();
  const placeholder =
    contact.kind === "main"
      ? gt("Message {name}", { name: contact.name })
      : gt("Message this room");
  const label = control
    ? stopping
      ? gt("Stop response")
      : gt("Resume queue")
    : retry
      ? gt("Retry send")
      : gt("Send");
  const Action = control
    ? stopping
      ? IconPlayerStopFilled
      : IconPlayerPlayFilled
    : retry
      ? IconRefresh
      : IconArrowUp;
  return (
    <>
      <ConnectTimeline
        contact={contact}
        rows={room?.rows ?? main.rows}
        empty={blocked ?? (room ? contact.name : gt("What’s on your mind?"))}
      />
      <View style={{ paddingHorizontal: 14, paddingBottom: 10, gap: 8 }}>
        {feedback ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[
              styles.note,
              {
                color:
                  draft.status === "rejected" || draft.status === "controlError"
                    ? colors.error
                    : colors.muted,
              },
            ]}
          >
            {feedback}
          </Text>
        ) : null}
        {room && canOperate ? (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 6 }}
          >
            {[null, ...room.members].map((member) => {
              const selected = draft.recipient === (member?.botId ?? null);
              return (
                <Pressable
                  key={member ? "bot:" + member.botId : "coordinator"}
                  testID={"connect-recipient-" + (member?.botId ?? "coordinator")}
                  disabled={sending || retry}
                  accessibilityRole="button"
                  accessibilityState={{ selected, disabled: sending || retry }}
                  onPress={() => edit(draft.text, member?.botId ?? null)}
                  style={[
                    styles.center,
                    {
                      minHeight: 44,
                      paddingHorizontal: 14,
                      borderRadius: 22,
                      backgroundColor: selected ? colors.bubble : colors.canvas,
                    },
                  ]}
                >
                  <Text style={{ fontSize: 14, color: selected ? colors.text : colors.muted }}>
                    {member
                      ? "@" + member.name
                      : gt("Coordinator") + (room.coordinator ? " · " + room.coordinator.name : "")}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}
        {canOperate ? (
          <View
            style={[
              styles.row,
              {
                padding: 6,
                paddingLeft: 18,
                borderRadius: 28,
                backgroundColor: colors.surface,
                boxShadow: "0 1px 3px rgba(0,0,0,0.08), 0 7px 20px rgba(0,0,0,0.07)",
                alignItems: "flex-end",
              },
            ]}
          >
            <TextInput
              testID="connect-composer"
              accessibilityLabel={placeholder}
              multiline
              value={draft.text}
              onChangeText={(text) => edit(text)}
              editable={!sending && !retry}
              placeholder={placeholder}
              placeholderTextColor={colors.muted}
              selectionColor={colors.accent}
              style={[
                styles.fill,
                {
                  fontSize,
                  color: colors.text,
                  paddingVertical: 10,
                  minHeight: 44,
                  maxHeight: 144,
                },
              ]}
            />
            <Pressable
              testID={control ? (stopping ? "connect-stop" : "connect-resume") : "connect-send"}
              accessibilityLabel={label}
              accessibilityRole="button"
              accessibilityState={{ disabled: !enabled, busy: sending }}
              disabled={!enabled}
              onPress={() => {
                if (!enabled) return;
                if (control && contact.kind === "main") {
                  void submit(() => controlRun(contact.id, main, uuidv4()));
                } else {
                  void submit(target);
                }
              }}
              style={({ pressed }) => [
                styles.icon,
                {
                  backgroundColor: enabled ? colors.action : colors.quiet,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              {sending ? (
                <ActivityIndicator color={colors.text} />
              ) : (
                <Action size={control ? 18 : 24} color={enabled ? colors.onAction : colors.muted} />
              )}
            </Pressable>
          </View>
        ) : null}
      </View>
    </>
  );
}
