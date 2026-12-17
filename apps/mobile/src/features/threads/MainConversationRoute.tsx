import { useAtomValue } from "@effect/atom-react";
import { sessionDeniesScope } from "@exodus/client-runtime/access";
import { selectMainBot } from "@exodus/client-runtime/bot";
import {
  makeMainSendEnvelope,
  selectMainSendEligibility,
  type MainSendEligibility,
} from "@exodus/client-runtime/conversation";
import { getExodusEnvironmentStreams } from "@exodus/client-runtime/protocol/projection";
import type { RpcSession } from "@exodus/client-runtime/transport/rpc";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  sessionGrantsScope,
} from "@exodus/contracts/access";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { LegendList } from "@legendapp/list/react-native";
import type { StaticScreenProps } from "@react-navigation/native";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { uuidv4 } from "../../lib/uuid";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { environmentSession, sessionHasScope, useEnvironmentScope } from "../../state/session";
import { useEnvironmentThread } from "../../state/threads";
import {
  claimMainSend,
  composerDraftsLoadedAtom,
  flushComposerDrafts,
  getComposerDraftSnapshot,
  setComposerDraftText,
  settleMainSend,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import { useAtomCommand } from "../../state/use-atom-command";
import { appAtomRegistry } from "../../state/atom-registry";

const streams = getExodusEnvironmentStreams(connectionAtomRuntime);

export function MainConversationRoute({ route }: StaticScreenProps<{ environmentId: string }>) {
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const session = useAtomValue(environmentSession.sessionStateAtom(environmentId));
  const scope = AuthOrchestrationReadScope;
  const canRead = sessionHasScope(session, scope);
  const previouslyVerified = AsyncResult.getOrElse(session, () => null);
  const gt = useGT();
  if (sessionDeniesScope(session, scope))
    return (
      <AppText className="m-4 text-foreground">
        {gt("This connection cannot read the conversation.")}
      </AppText>
    );
  if (!previouslyVerified?.authenticated)
    return <AppText className="m-4 text-foreground">{gt("Loading conversation…")}</AppText>;
  // Network failure is not a new identity or an explicit denial. Keep the pending request
  // mounted without rendering conversation data until this connection can read it again.
  return (
    <MainConversation
      key={JSON.stringify([environmentId, previouslyVerified.localSubjectId ?? null])}
      environmentId={environmentId}
      canRead={canRead}
      subjectId={previouslyVerified.localSubjectId ?? ""}
    />
  );
}

function MainConversation({
  environmentId,
  canRead,
  subjectId,
}: {
  environmentId: EnvironmentId;
  canRead: boolean;
  subjectId: string;
}) {
  const gt = useGT();
  const projection = useAtomValue(streams.domainProjection({ environmentId, input: {} }));
  const state = AsyncResult.getOrElse(projection, () => null);
  const bot = state === null ? undefined : selectMainBot(state);
  if (!state || !bot)
    return (
      <AppText className="m-4 text-foreground" accessibilityRole="text">
        {projection._tag === "Failure"
          ? gt("Could not load the conversation.")
          : state
            ? gt("No main Bot is configured.")
            : gt("Loading conversation…")}
      </AppText>
    );

  // A Main conversation belongs to one Bot. A new binding for the same Bot is not a new
  // conversation: keep an uncertain request intact so the Host can replay its receipt.
  return (
    <MainChat
      key={bot.botId}
      environmentId={environmentId}
      canRead={canRead}
      name={bot.name}
      subjectId={subjectId}
      draftKey={environmentId + ":main:" + JSON.stringify([subjectId, bot.botId])}
      target={selectMainSendEligibility(state, bot.botId)}
    />
  );
}

function MainChat({
  environmentId,
  canRead,
  name,
  subjectId,
  draftKey,
  target,
}: {
  environmentId: EnvironmentId;
  canRead: boolean;
  name: string;
  subjectId: string;
  draftKey: string;
  target: MainSendEligibility;
}) {
  const gt = useGT();
  const { bottom } = useSafeAreaInsets();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const binding = target.binding;
  const messages = Option.getOrNull(
    useEnvironmentThread(
      environmentId,
      canRead && binding?.status === "valid" ? binding.threadId : null,
    ).data,
  )?.messages;
  const dispatch = useAtomCommand(streams.dispatchCommand, { reportFailure: false });
  const { text, mainSend: pending } = useComposerDraft(draftKey);
  const draftsLoaded = useAtomValue(composerDraftsLoadedAtom);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const sending = useRef(false);

  const readSendSession = () => {
    const proof = appAtomRegistry.get(environmentSession.verifiedSessionAtom(environmentId));
    if (
      !proof ||
      proof === "unauthenticated" ||
      !subjectId ||
      proof.localSubjectId !== subjectId ||
      !sessionGrantsScope(proof, AuthOrchestrationReadScope) ||
      !sessionGrantsScope(proof, AuthOrchestrationOperateScope)
    )
      return null;
    const transport = appAtomRegistry.get(environmentSession.transportSessionAtom(environmentId));
    return transport._tag === "Success" ? Option.getOrNull(transport.value) : null;
  };

  async function send() {
    if (sending.current || !draftsLoaded) return;
    const connection = readSendSession();
    if (connection === null) return;
    const maySend = (selected: RpcSession) =>
      selected === connection && readSendSession() === connection;
    const current = getComposerDraftSnapshot(draftKey);
    if ((!target.eligible && current.mainSend === undefined) || !current.text.trim()) return;
    sending.current = true;
    setBusy(true);
    const submit = async () => {
      const attempt = claimMainSend(draftKey, {
        requestId: uuidv4(),
        expectedVersion: binding?.status === "valid" ? binding.version : null,
      });
      // Do not send until the same request can be reconstructed even if the app dies.
      await flushComposerDrafts();
      if (!maySend(connection)) return;
      const input = { ...makeMainSendEnvelope({ ...attempt, botId: target.botId }), maySend };
      const result = await dispatch({ environmentId, input });
      if (result._tag === "Success") {
        const accepted = result.value.outcome.kind !== "error";
        settleMainSend(draftKey, attempt.requestId, accepted);
        setFeedback(
          accepted ? "" : gt("The Host did not accept this message. Your draft is still here."),
        );
      } else {
        setFeedback(gt("Could not confirm delivery. Retry this message to use the same request."));
      }
    };
    await submit().catch(() => {
      setFeedback(gt("Could not confirm delivery. Retry this message to use the same request."));
    });
    sending.current = false;
    setBusy(false);
  }

  if (!canRead)
    return <AppText className="m-4 text-foreground">{gt("Loading conversation…")}</AppText>;

  return (
    <KeyboardAvoidingView
      className="flex-1 bg-screen"
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={{ paddingBottom: bottom }}
    >
      <AppText className="px-4 py-2 text-foreground-muted">{name}</AppText>
      <LegendList
        accessibilityLabel={gt("Recent messages")}
        data={
          messages
            ?.filter((message) => message.role !== "system" && !message.workflowScript)
            .slice(-50) ?? []
        }
        renderScrollComponent={NativeScrollView}
        estimatedItemSize={52}
        alignItemsAtEnd
        maintainScrollAtEnd
        keyExtractor={(message) => message.id}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <View className={item.role === "user" ? "self-end px-4 py-2" : "self-start px-4 py-2"}>
            <AppText className="text-foreground" selectable>
              {item.text}
            </AppText>
          </View>
        )}
      />
      <View className="gap-2 px-4 pb-2">
        {feedback ? (
          <AppText className="text-foreground" accessibilityLiveRegion="polite">
            {feedback}
          </AppText>
        ) : null}
        {!canOperate ? (
          <AppText className="text-foreground-muted">{gt("This connection is read-only.")}</AppText>
        ) : (
          <>
            <TextInput
              className="min-h-12 rounded-xl bg-subtle px-3 py-2 text-foreground"
              accessibilityLabel={gt("Message")}
              value={text}
              editable={draftsLoaded && !busy && pending === undefined}
              onChangeText={(value) => setComposerDraftText(draftKey, value)}
              multiline
            />
            <Button
              tone="primary"
              label={pending ? gt("Retry") : gt("Send")}
              disabled={
                !subjectId ||
                !draftsLoaded ||
                (!target.eligible && pending === undefined) ||
                !text.trim()
              }
              loading={busy}
              onPress={() => void send()}
            />
          </>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}
