import { runStopMatchesPlayback, type VoiceRunStop } from "../session/voiceRunStop";

type AudioReply = {
  readonly requestId: string;
  readonly contentType: "audio/mpeg" | "audio/wav" | "audio/ogg";
  readonly audioBase64: string;
};

export interface ReadAloudSource {
  readonly synthesize: (requestId: string, signal: AbortSignal) => Promise<AudioReply>;
  readonly cancel: (requestId: string) => Promise<unknown>;
}

export type ReadAloudState = "idle" | "preparing" | "playing" | "failed";

interface Playback {
  readonly audio: HTMLAudioElement;
  readonly release: () => void;
}

interface Flight {
  readonly abort: AbortController;
  readonly requestId: string;
  readonly source: ReadAloudSource;
  synthesisPending: boolean;
  playback: Playback | null;
}

let activePlayback: { readonly stop: () => void; readonly runStop: VoiceRunStop | undefined } | null =
  null;

export function stopActiveMessageReadAloud() {
  activePlayback?.stop();
}

export function stopMessageReadAloudForRun(stop: VoiceRunStop) {
  const active = activePlayback;
  if (active?.runStop && runStopMatchesPlayback(active.runStop, stop)) active.stop();
}

function preparePlayback(reply: AudioReply): Playback {
  const decoded = atob(reply.audioBase64);
  const bytes = Uint8Array.from(decoded, (value) => value.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: reply.contentType }));
  const audio = new Audio(url);
  return {
    audio,
    release: () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
    },
  };
}

// Only one reply may own the speaker in this browser, regardless of how many timelines are mounted.
export function createMessageReadAloud(
  onState: (state: ReadAloudState) => void,
  loadAudio: (reply: AudioReply) => Playback = preparePlayback,
) {
  let flight: Flight | null = null;

  const finish = (result: ReadAloudState, cancelPending = false) => {
    const current = flight;
    if (current === null) return;
    flight = null;
    if (activePlayback?.stop === stop) activePlayback = null;

    current.abort.abort();
    if (cancelPending && current.synthesisPending) {
      // Same connection and request ID. Never pick an alternate environment or a local voice.
      void current.source.cancel(current.requestId).catch(() => {});
    }
    current.playback?.release();
    onState(result);
  };
  const stop = () => finish("idle", true);

  async function start(requestId: string, source: ReadAloudSource, runStop?: VoiceRunStop) {
    stopActiveMessageReadAloud();
    const pending: Flight = {
      abort: new AbortController(),
      requestId,
      source,
      synthesisPending: true,
      playback: null,
    };
    flight = pending;
    activePlayback = { stop, runStop };
    onState("preparing");

    try {
      const reply = await source.synthesize(requestId, pending.abort.signal);
      if (flight !== pending) return;
      pending.synthesisPending = false;
      if (reply.requestId !== requestId) {
        finish("failed");
        return;
      }
      const playback = loadAudio(reply);
      pending.playback = playback;
      playback.audio.addEventListener(
        "ended",
        () => {
          if (flight === pending) finish("idle");
        },
        { once: true },
      );
      playback.audio.addEventListener(
        "error",
        () => {
          if (flight === pending) finish("failed");
        },
        { once: true },
      );

      await playback.audio.play();
      if (flight === pending) onState("playing");
    } catch {
      if (flight === pending) {
        pending.synthesisPending = false;
        finish("failed");
      }
    }
  }

  return { start, stop } as const;
}
