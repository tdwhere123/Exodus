import type {
  AgentRuntimeSteerClear,
  AgentRuntimeSteerResult,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  piRecordField,
  piRecordString,
  type PiRpcConnection,
  type PiRpcRecord,
} from "../protocol/rpc.ts";

const lanes = ["steering", "followUp"] as const;
type Lane = (typeof lanes)[number];
type NativeQueues = Record<Lane, ReadonlyArray<string>>;
type Steer = { readonly messageId: string; readonly text: string; readonly hasImages: boolean };

export type PiSteerAcknowledgement = AgentRuntimeSteerResult["status"];
type PiSteerClearResult = AgentRuntimeSteerClear<string>;

const unknown: PiSteerClearResult = { status: "unknown" };

function texts(value: unknown): value is ReadonlyArray<string> {
  return Array.isArray(value) && value.every((text) => typeof text === "string");
}

function readQueues(value: unknown): NativeQueues | undefined {
  const steering = piRecordField(value, "steering");
  const followUp = piRecordField(value, "followUp");
  if (texts(steering) && texts(followUp)) return { steering, followUp };
}

export class PiSteerQueue {
  private native: NativeQueues = { steering: [], followUp: [] };
  private readonly additions = { steering: 0, followUp: 0 };
  private readonly acknowledgments = { steering: 0, followUp: 0 };
  private readonly unread: Record<Lane, Array<Steer>> = { steering: [], followUp: [] };
  private readonly acknowledgedIds = new Set<string>();
  private removed: { readonly lane: Lane; readonly text: string } | undefined;
  private uncertain = false;
  private clearing:
    | { readonly id: string; readonly reply: Deferred.Deferred<PiSteerClearResult> }
    | undefined;

  observe(event: PiRpcRecord): NativeQueues | undefined {
    const queues = readQueues(event);
    if (queues === undefined) return undefined;
    for (const lane of lanes) {
      const before = this.native[lane];
      const after = queues[lane];
      this.additions[lane] += Math.max(0, after.length - before.length);
      const head = before[0];
      if (
        head !== undefined &&
        before.length === after.length + 1 &&
        after.every((t, i) => t === before[i + 1])
      ) {
        this.removed = { lane, text: head };
      }
    }
    this.native = queues;
    return queues;
  }

  acknowledge(messageId: string, prompt: PiRpcRecord, response: PiRpcRecord): boolean {
    if (typeof response["id"] !== "string") {
      this.uncertain = true;
      return false;
    }
    if (response["success"] === false) return false;
    const disposition = piRecordString(response["data"], "disposition");
    if (response["success"] === true && (disposition === "started" || disposition === "handled"))
      return false;
    const lane = prompt["streamingBehavior"] === "followUp" ? "followUp" : "steering";
    const text = prompt["message"];
    if (response["success"] !== true || disposition !== "queued" || typeof text !== "string") {
      this.uncertain = true;
      return false;
    }
    if (this.acknowledgedIds.has(messageId)) {
      this.uncertain = true;
      return false;
    }
    this.acknowledgedIds.add(messageId);
    this.acknowledgments[lane]++;
    this.unread[lane].push({ messageId, text, hasImages: Array.isArray(prompt["images"]) });
    return true;
  }

  acknowledgeDisposition(
    messageId: string | undefined,
    prompt: PiRpcRecord,
    response: PiRpcRecord,
  ): PiSteerAcknowledgement {
    // Even malformed replies should update the queue's uncertainty bookkeeping.
    const recorded = messageId === undefined || this.acknowledge(messageId, prompt, response);
    if (response["success"] !== true) return "unknown";
    const disposition = piRecordString(response["data"], "disposition");
    if (disposition === "handled") return "handled";
    return recorded && disposition === "queued" ? "queued" : "unknown";
  }

  consume(message: unknown): string | undefined {
    const removed = this.removed;
    this.removed = undefined;
    if (removed === undefined) return;
    const { lane, text } = removed;
    const head = this.unread[lane][0];
    const content = piRecordField(message, "content");
    const deliveredText =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? piRecordString(content[0], "text")
          : undefined;
    if (
      this.additions[lane] === this.acknowledgments[lane] &&
      head?.text === text &&
      (deliveredText === text || (head.hasImages && deliveredText?.startsWith(`${text}\n\n`)))
    ) {
      return this.unread[lane].shift()?.messageId;
    }
  }

  remaining(): ReadonlyArray<string> {
    return lanes.flatMap((lane) => this.unread[lane].map(({ messageId }) => messageId));
  }

  snapshot(): NativeQueues {
    return this.native;
  }

  clear = Effect.fn("PiSteerQueue.clear")(function* (
    this: PiSteerQueue,
    connection: PiRpcConnection,
    id: string,
  ) {
    if (this.clearing !== undefined) return unknown;
    const reply = yield* Deferred.make<PiSteerClearResult>();
    const clearing = { id: `clear-queue:${id}`, reply };
    this.clearing = clearing;
    return yield* connection.send({ type: "clear_queue", id: clearing.id }).pipe(
      Effect.andThen(Deferred.await(reply)),
      Effect.timeoutOption("2 seconds"),
      Effect.map((result) => Option.getOrUndefined(result) ?? unknown),
      Effect.orElseSucceed(() => unknown),
      Effect.ensuring(
        Effect.sync(() => {
          if (this.clearing === clearing) {
            this.clearing = undefined;
          }
        }),
      ),
    );
  });

  acceptClearReply(event: PiRpcRecord, hasPendingPrompt: () => boolean) {
    const clear = this.clearing;
    if (clear === undefined || event["id"] !== clear.id) return;
    const queues =
      event["command"] === "clear_queue" && event["success"] === true
        ? readQueues(event["data"])
        : undefined;
    const unreadMessageIds = this.remaining();
    const proven =
      queues !== undefined &&
      !this.uncertain &&
      !hasPendingPrompt() &&
      lanes.every((lane) => {
        if (this.acknowledgments[lane] === 0) return true;
        const queued = this.unread[lane];
        return (
          this.additions[lane] === this.acknowledgments[lane] &&
          queued.length === queues[lane].length &&
          queued.every(({ text }, i) => text === queues[lane][i])
        );
      });
    this.removed = undefined;
    if (proven) {
      for (const lane of lanes) {
        this.unread[lane].length = 0;
      }
      this.native = { steering: [], followUp: [] };
    }
    return Deferred.succeed(
      clear.reply,
      proven ? ({ status: "cleared", unreadMessageIds } satisfies PiSteerClearResult) : unknown,
    );
  }
}
