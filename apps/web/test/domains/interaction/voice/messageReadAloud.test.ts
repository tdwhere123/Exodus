import {
  BindingId,
  ConversationId,
  EnvironmentId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import {
  createMessageReadAloud,
  stopActiveMessageReadAloud,
  stopMessageReadAloudForRun,
  type ReadAloudSource,
} from "~/domains/interaction/voice/playback/messageReadAloud";

const audioReply = (requestId: string) => ({
  requestId,
  contentType: "audio/wav" as const,
  audioBase64: "AAAA",
});

function heldSource() {
  const settled = Promise.withResolvers<ReturnType<typeof audioReply>>();
  return {
    settled,
    source: {
      synthesize: vi.fn<ReadAloudSource["synthesize"]>(() => settled.promise),
      cancel: vi.fn<ReadAloudSource["cancel"]>(async () => undefined),
    },
  };
}

function fixtureAudio() {
  const media = new EventTarget() as HTMLAudioElement;
  const play = vi.fn<HTMLAudioElement["play"]>(async () => undefined);
  media.play = play;
  const release = vi.fn();
  const load = vi.fn(() => ({ audio: media, release }));
  return { play, release, load, media };
}

it("stops pending synthesis immediately and never plays its late audio", async () => {
  const { source, settled } = heldSource();
  const state = vi.fn();
  const { play, load } = fixtureAudio();
  const ctl = createMessageReadAloud(state, load);
  const starting = ctl.start("old-request", source);

  expect(state).toHaveBeenLastCalledWith("preparing");
  const signal = source.synthesize.mock.lastCall?.[1];
  expect(signal?.aborted).toBe(false);
  ctl.stop();
  expect(signal?.aborted).toBe(true);
  expect(source.cancel).toHaveBeenCalledExactlyOnceWith("old-request");
  expect(state).toHaveBeenLastCalledWith("idle");
  settled.resolve(audioReply("old-request"));
  await starting;
  expect(load).not.toHaveBeenCalled();
  expect(play).not.toHaveBeenCalled();
});

it("keeps an equivalent owner on repaint but cancels if its connection is replaced", async () => {
  const { source, settled } = heldSource();
  const state = vi.fn();
  const playback = fixtureAudio();
  const ctl = createMessageReadAloud(state, playback.load);
  const owner = { connection: {}, botId: "bot", text: "reply" };
  const started = ctl.start("owned", { ...source, owner });
  ctl.retainOwner({ ...source, owner: { ...owner } }, undefined);
  expect(source.cancel).not.toHaveBeenCalled();
  expect(state).toHaveBeenLastCalledWith("preparing");

  ctl.retainOwner({ ...source, owner: { ...owner, connection: {} } }, undefined);
  expect(source.cancel).toHaveBeenCalledExactlyOnceWith("owned");
  expect(state).toHaveBeenLastCalledWith("idle");
  settled.resolve(audioReply("owned"));
  await started;
  expect(playback.load).not.toHaveBeenCalled();
});

it("serializes the speaker across messages; a previous ended event cannot stop the new reply", async () => {
  const { source: first, settled: firstReply } = heldSource();
  const { source: second, settled: secondReply } = heldSource();
  const played = fixtureAudio();
  const next = fixtureAudio();
  const firstState = vi.fn();
  const secondState = vi.fn();
  const a = createMessageReadAloud(firstState, played.load);
  const b = createMessageReadAloud(secondState, next.load);

  const start = a.start("first", first);
  firstReply.resolve(audioReply("first"));
  await start;
  expect(firstState).toHaveBeenLastCalledWith("playing");

  const switching = b.start("second", second);
  expect(played.release).toHaveBeenCalledTimes(1);
  expect(first.cancel).not.toHaveBeenCalled();
  expect(firstState).toHaveBeenLastCalledWith("idle");
  secondReply.resolve(audioReply("second"));
  await switching;

  played.media.dispatchEvent(new Event("ended"));
  expect(secondState).toHaveBeenLastCalledWith("playing");
  expect(next.release).not.toHaveBeenCalled();
  stopActiveMessageReadAloud(); // e.g. microphone starts
  expect(next.release).toHaveBeenCalledTimes(1);
  expect(secondState).toHaveBeenLastCalledWith("idle");
});

it("does not decode another request's reply or replay rejected media", async () => {
  const state = vi.fn();
  const { source, settled } = heldSource();
  const playback = fixtureAudio();
  const ctl = createMessageReadAloud(state, playback.load);
  const starting = ctl.start("expected", source);
  settled.resolve(audioReply("foreign"));
  await starting;
  expect(playback.load).not.toHaveBeenCalled();
  expect(state).toHaveBeenLastCalledWith("failed");

  playback.play.mockRejectedValueOnce(new Error("autoplay denied"));
  await ctl.start("expected", {
    ...source,
    synthesize: async () => audioReply("expected"),
  });
  expect(playback.release).toHaveBeenCalledTimes(1);
  expect(state).toHaveBeenLastCalledWith("failed");
});

it("matches a run stop to originating host, binding generation and Run, never cutting older narration", async () => {
  const scope = {
    environmentId: EnvironmentId.make("environment"),
    conversationId: ConversationId.make("conversation"),
    bindingId: BindingId.make("binding"),
    generation: 1,
    threadId: ThreadId.make("thread"),
  };
  const runId = RunId.make("this-reply");
  const { source, settled } = heldSource();
  const state = vi.fn();
  const playback = fixtureAudio();
  const ctl = createMessageReadAloud(state, playback.load);
  const preparing = ctl.start("tts-reply", source, { scope, runId });
  const signal = source.synthesize.mock.lastCall?.[1];
  stopMessageReadAloudForRun({ scope, runId: RunId.make("newer-chat-turn") });
  stopMessageReadAloudForRun({ scope: { ...scope, generation: 2 }, runId });
  stopMessageReadAloudForRun({
    scope: { ...scope, environmentId: EnvironmentId.make("other-host") },
    runId,
  });
  expect(signal?.aborted).toBe(false);
  expect(source.cancel).not.toHaveBeenCalled();

  stopMessageReadAloudForRun({ scope, runId });
  expect(signal?.aborted).toBe(true);
  expect(source.cancel).toHaveBeenCalledExactlyOnceWith("tts-reply");
  settled.resolve(audioReply("tts-reply"));
  await preparing;
  expect(playback.play).not.toHaveBeenCalled();

  await ctl.start(
    "historical",
    { ...source, synthesize: async () => audioReply("historical") },
    {
      scope,
      runId: RunId.make("older-finished"),
    },
  );
  stopMessageReadAloudForRun({ scope, runId });
  expect(state).toHaveBeenLastCalledWith("playing");
  expect(playback.release).not.toHaveBeenCalled();
  ctl.stop();
});
