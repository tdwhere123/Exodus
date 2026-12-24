import { useAtomValue } from "@effect/atom-react";
import { sessionDeniesScope } from "@exodus/client-runtime/access";
import { selectMainBot } from "@exodus/client-runtime/bot";
import {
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
import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { uuidv4 } from "../../lib/uuid";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { environmentSession, sessionHasScope, useEnvironmentScope } from "../../state/session";
import { environmentThreads, useEnvironmentThread } from "../../state/threads";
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
import {
  readMainQueuePauseState,
  submitMainSend,
  type MainPausedSendChoice,
  type MainPausedSendPrompt,
} from "./mainPausedSend";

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
  const threadState = useEnvironmentThread(
    environmentId,
    canRead && binding?.status === "valid" ? binding.threadId : null,
  );
  const messages = Option.getOrNull(threadState.data)?.messages;
  const dispatch = useAtomCommand(streams.dispatchCommand, { reportFailure: false });
  const { text, mainSend: pending } = useComposerDraft(draftKey);
  const draftsLoaded = useAtomValue(composerDraftsLoadedAtom);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [prompt, setPrompt] = useState<MainPausedSendPrompt | null>(null);
  // The Host refused a send for a pause the local projection has not shown yet.
  const [awaitingQueue, setAwaitingQueue] = useState(false);
  const sending = useRef(false);
  // Async sends re-read the queue after awaiting the Host; derive the binding from the live
  // projection instead of the one captured when the send started.
  const botId = target.botId;
  const renderedBinding = target.binding;
  const readQueue = () => {
    const projection = AsyncResult.getOrElse(
      appAtomRegistry.get(streams.domainProjection({ environmentId, input: {} })),
      () => null,
    );
    const currentBinding =
      projection === null ? renderedBinding : selectMainSendEligibility(projection, botId).binding;
    if (currentBinding === null || currentBinding.status !== "valid")
      return readMainQueuePauseState(currentBinding, null);
    const latest = AsyncResult.getOrElse(
      appAtomRegistry.get(environmentThreads.stateAtom(environmentId, currentBinding.threadId)),
      () => null,
    );
    return readMainQueuePauseState(
      currentBinding,
      latest === null ? null : Option.getOrNull(latest.data),
      latest?.status,
    );
  };
  const queue = readMainQueuePauseState(
    binding,
    Option.getOrNull(threadState.data),
    threadState.status,
  );
  const queuePaused = queue.status === "loaded" && queue.paused;
  const queueSettledOpen = queue.status === "loaded" && !queue.paused && queue.settled;
  const queuePauseVersion = queue.status === "loaded" ? queue.pauseVersion : null;
  const queueHeldCount = queue.status === "loaded" ? queue.heldCount : 0;

  // The queue changed while a choice was open: show the latest pause and ask again.
  useEffect(() => {
    setPrompt((current) => {
      if (current === null) return current;
      if (!queuePaused) return null;
      if (queuePauseVersion === null) return current;
      if (current.pauseVersion === queuePauseVersion)
        return current.heldCount === queueHeldCount
          ? current
          : { ...current, heldCount: queueHeldCount };
      return { pauseVersion: queuePauseVersion, heldCount: queueHeldCount, changed: true };
    });
  }, [queuePaused, queuePauseVersion, queueHeldCount]);

  // Once the projection catches up with the pause, show the choice for its current version.
  useEffect(() => {
    if (!awaitingQueue) return;
    if (queue.status === "loaded" && queue.paused) {
      setPrompt({ pauseVersion: queue.pauseVersion, heldCount: queue.heldCount, changed: true });
      setAwaitingQueue(false);
      setFeedback("");
    } else if (queue.status === "unbound" || queueSettledOpen) {
      // The queue is gone or the live projection shows no pause: stop waiting and report the
      // refusal instead of waiting for a pause that will not appear.
      setAwaitingQueue(false);
      setFeedback(gt("The Host did not accept this message. Your draft is still here."));
    }
  }, [awaitingQueue, queue, queueSettledOpen, gt]);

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

  async function send(choice?: MainPausedSendChoice) {
    if (sending.current || !draftsLoaded) return;
    const connection = readSendSession();
    if (connection === null) return;
    const maySend = (selected: RpcSession) =>
      selected === connection && readSendSession() === connection;
    const current = getComposerDraftSnapshot(draftKey);
    if ((!target.eligible && current.mainSend === undefined) || !current.text.trim()) return;
    // An unconfirmed request is replayed exactly; a new choice must not reuse its requestId.
    if (current.mainSend !== undefined) choice = undefined;
    sending.current = true;
    setBusy(true);
    const submit = async () => {
      const outcome = await submitMainSend(
        {
          botId: target.botId,
          pending: () => getComposerDraftSnapshot(draftKey).mainSend,
          draftText: () => getComposerDraftSnapshot(draftKey).text,
          claim: (next) => claimMainSend(draftKey, next),
          flush: flushComposerDrafts,
          settle: (requestId, accepted) => settleMainSend(draftKey, requestId, accepted),
          readQueue,
          maySend: () => maySend(connection),
          dispatch: (envelope) => dispatch({ environmentId, input: { ...envelope, maySend } }),
        },
        choice,
        {
          requestId: uuidv4(),
          expectedVersion: binding?.status === "valid" ? binding.version : null,
        },
      );
      switch (outcome.kind) {
        case "accepted":
          setPrompt(null);
          setFeedback("");
          return;
        case "disposition_required":
          setPrompt(outcome.prompt);
          setFeedback("");
          return;
        case "queue_unknown":
          setFeedback(gt("The queue state is still loading. Your draft is still here."));
          return;
        case "queue_refresh":
          setPrompt(null);
          setAwaitingQueue(true);
          setFeedback(
            gt(
              "The Host reported a paused queue. Waiting for the latest queue state. Your draft is still here.",
            ),
          );
          return;
        case "legacy_conflict":
          // The released legacy request is retried through the normal gate on the next send.
          setPrompt(null);
          setFeedback(gt("The Host did not accept this message. Your draft is still here."));
          return;
        case "abandoned":
          return;
        case "rejected":
          setPrompt(null);
          setFeedback(gt("The Host did not accept this message. Your draft is still here."));
          return;
        case "unconfirmed":
          setFeedback(
            gt("Could not confirm delivery. Retry this message to use the same request."),
          );
          return;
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
        {canOperate && awaitingQueue && prompt === null ? (
          <View className="gap-2 rounded-xl bg-subtle px-3 py-2">
            <Button
              tone="text"
              label={gt("Cancel")}
              disabled={busy}
              onPress={() => {
                setAwaitingQueue(false);
                setFeedback("");
              }}
            />
          </View>
        ) : null}
        {canOperate && pending !== undefined && prompt !== null ? (
          <View className="gap-2 rounded-xl bg-subtle px-3 py-2">
            <AppText className="text-foreground" accessibilityLiveRegion="polite">
              {gt(
                "The previous send is not confirmed. Retry sends it again with the same choice. Your draft is still here.",
              )}
            </AppText>
          </View>
        ) : null}
        {canOperate && pending === undefined && prompt !== null ? (
          <View className="gap-2 rounded-xl bg-subtle px-3 py-2">
            <AppText className="text-foreground" accessibilityLiveRegion="polite">
              {prompt.changed
                ? gt(
                    "The paused queue changed ({count} held). Choose again. Your draft is still here.",
                    { count: prompt.heldCount },
                  )
                : gt("The queue is paused ({count} held). Choose how to send your message.", {
                    count: prompt.heldCount,
                  })}
            </AppText>
            <Button
              tone="secondary"
              label={gt("Resume queue and send")}
              disabled={busy}
              onPress={() =>
                void send({
                  action: "resume_then_send",
                  expectedPauseVersion: prompt.pauseVersion,
                })
              }
            />
            <Button
              tone="danger"
              label={gt("Clear queue and send")}
              disabled={busy}
              onPress={() =>
                void send({ action: "clear_and_send", expectedPauseVersion: prompt.pauseVersion })
              }
            />
            <Button
              tone="text"
              label={gt("Cancel")}
              disabled={busy}
              onPress={() => {
                setPrompt(null);
                setFeedback("");
              }}
            />
          </View>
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
                !text.trim() ||
                (pending === undefined && prompt !== null) ||
                awaitingQueue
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
