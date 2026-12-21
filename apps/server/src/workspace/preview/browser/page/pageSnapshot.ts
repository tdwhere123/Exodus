// @effect-diagnostics globalDate:off globalTimers:off - Playwright callbacks run outside the Effect runtime.

import type {
  PreviewAutomationConsoleEntry,
  PreviewAutomationNetworkEntry,
  PreviewAutomationSnapshot,
  PreviewAutomationSnapshotMetadata,
  PreviewAutomationSnapshotStage,
} from "@exodus/contracts/workspace";
import { PreviewHostOperationError } from "@exodus/preview-core/host";
import {
  DOTTED_SCRIPT,
  DottedPatternTooLongError,
  MASKED_VALUE,
  SHRINK_PNG_SCRIPT,
  SNAPSHOT_SCRIPT,
  buildDottedPattern,
  finalRecordingPaintExpression,
  maskAriaSnapshotTree,
  readJpegDimensions,
  readPngDimensions,
  withoutDataPayload,
  withoutDataUrlsInText,
  withoutTreeDataPayloads,
} from "@exodus/preview-core/page";
import { constVoid } from "effect/Function";
import type { CDPSession, ConsoleMessage, Frame, Page } from "playwright-core";

import { invalidateRefs, refsFor } from "./pageRefs.ts";

const MAX_VISIBLE_TEXT_LENGTH = 20_000;
const MAX_SCREENSHOT_WIDTH = 1280;
// Two attempts must fit in a snapshot's 10-second deadline.
const SCREENSHOT_TIMEOUT_MS = 3_000;
// The broker waits 15s for the host; a snapshot, retry included, answers well before.
const SNAPSHOT_TIMEOUT_MS = 10_000;
const FRAME_ANSWER_MS = 1_000;

/**
 * Chromium's own console messages, which carry no arguments, quote `data:` URLs whole, as in a
 * blocked navigation or a CSP violation. Everything after the first one goes, since Chromium
 * accepts any type and a payload can hold any character. What a page logs itself is its own
 * text, like anything else it shows, so it stays.
 */
export const consoleText = (message: ConsoleMessage) =>
  message.args().length > 0 ? message.text() : withoutDataUrlsInText(message.text());

const pageChanged = () =>
  new PreviewHostOperationError({
    tag: "PreviewAutomationExecutionError",
    message: "The page changed while capturing its snapshot. Take another snapshot.",
  });

type SnapshotStage = typeof PreviewAutomationSnapshotStage.Type;

/**
 * Running stages are counted, since a retry can overlap the previous attempt's unanswered
 * screenshot. A stage whose own timeout fired has stopped running but is still the cause.
 */
interface SnapshotStages {
  readonly running: Map<SnapshotStage, number>;
  readonly timedOut: Set<SnapshotStage>;
}

const snapshotTimedOut = (stages?: SnapshotStages) =>
  new PreviewHostOperationError({
    tag: "PreviewAutomationTimeoutError",
    message: `Snapshot capture timed out after ${SNAPSHOT_TIMEOUT_MS}ms. Try the snapshot again.`,
    detail: {
      timeoutMs: SNAPSHOT_TIMEOUT_MS,
      pendingStages: stages ? [...new Set([...stages.timedOut, ...stages.running.keys()])] : [],
    },
  });

const frameUnanswered = () =>
  new PreviewHostOperationError({
    tag: "PreviewAutomationTimeoutError",
    message: `A frame on the page didn't answer within ${FRAME_ANSWER_MS}ms, so its content couldn't be checked for hidden values. Try the snapshot again.`,
    detail: { timeoutMs: FRAME_ANSWER_MS, pendingStages: ["frames"] },
  });

const isTimeout = (cause: unknown) => cause instanceof Error && cause.name === "TimeoutError";

/** Reuse one CDP session per out-of-process frame across snapshots. */
const frameSessions = new WeakMap<Frame, Promise<CDPSession>>();

/** Returns undefined on failure or frame timeout. */
const answered = <A>(promise: Promise<A>) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), FRAME_ANSWER_MS);
  });
  return Promise.race([promise.catch(() => undefined), late]).finally(() => clearTimeout(timer));
};

/** Isolated worlds prevent spoofing; desktop out-of-process frames use page worlds. Missing own-frame reads or changed frames fail; other missing reads return undefined. */
const openReaders = async (page: Page, cdp: CDPSession) => {
  const frames = page.frames();
  const owners = new Map<Frame, CDPSession | null | undefined>(
    await Promise.all(
      frames.map(async (frame) => {
        if (frame === page.mainFrame()) return [frame, cdp] as const;
        const session = frameSessions.get(frame) ?? page.context().newCDPSession(frame);
        frameSessions.set(frame, session);
        try {
          return [frame, await session] as const;
        } catch (cause) {
          frameSessions.delete(frame);
          // CdpRelay supports only the page; other refusals fall back to the parent session, failing if the frame is absent.
          const desktop = String(cause).includes("Only this preview tab's page can be attached");
          return [frame, desktop ? null : undefined] as const;
        }
      }),
    ),
  );
  const ownerOf = (frame: Frame): CDPSession | null => {
    const owner = owners.get(frame);
    if (owner !== undefined) return owner;
    const parent = frame.parentFrame();
    return parent ? ownerOf(parent) : null;
  };
  const sessionReader = (frame: Frame, session: CDPSession) => {
    const owned = frames.filter((each) => ownerOf(each) === session);
    const open = async () => {
      const { frameTree } = await session.send("Page.getFrameTree");
      const ids = (node: typeof frameTree): Array<string> => [
        node.frame.id,
        ...(node.childFrames ?? []).flatMap(ids),
      ];
      // A frame Playwright knows but this session doesn't would go unread.
      if (ids(frameTree).length !== owned.length) throw pageChanged();
      return Promise.all(
        ids(frameTree).map(async (frameId) => {
          const world = await session.send("Page.createIsolatedWorld", {
            frameId,
            worldName: "t3-preview",
          });
          return world.executionContextId;
        }),
      );
    };
    let contexts: ReturnType<typeof open> | undefined;
    const read = async () => {
      const values = (contexts ??= open()).then((ids) =>
        Promise.all(
          ids.map(async (contextId) => {
            const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
              contextId,
              expression: DOTTED_SCRIPT,
              returnByValue: true,
            });
            if (exceptionDetails) throw pageChanged();
            return result.value as Array<string>;
          }),
        ),
      );
      try {
        return (await values).flat();
      } catch (cause) {
        // The frame may have moved to another process; the next snapshot opens a new session.
        if (session !== cdp) {
          frameSessions.delete(frame);
          void session.detach().catch(constVoid);
        }
        throw cause;
      }
    };
    return { frames: owned, read };
  };
  const readers = [
    sessionReader(page.mainFrame(), cdp),
    ...frames.flatMap((frame) => {
      const owner = owners.get(frame);
      if (owner) return owner === cdp ? [] : [sessionReader(frame, owner)];
      const own = () => frame.evaluate(DOTTED_SCRIPT) as Promise<Array<string>>;
      return ownerOf(frame) === null ? [{ frames: [frame], read: own }] : [];
    }),
  ];
  return {
    readers,
    read: async (before?: ReadonlyArray<unknown>) => {
      const now = page.frames();
      if (now.length !== frames.length || now.some((frame, i) => frame !== frames[i])) {
        throw pageChanged();
      }
      return Promise.all(
        readers.map((reader, i) => {
          if (i === 0) return reader.read().catch(() => Promise.reject(pageChanged()));
          return before && !before[i] ? undefined : answered(reader.read());
        }),
      );
    },
  };
};

const scaledSize = (size: { readonly width: number; readonly height: number }, scale: number) =>
  scale < 1
    ? { width: Math.round(size.width * scale), height: Math.round(size.height * scale) }
    : size;

/**
 * A page's display ratio and CSS viewport, read in an isolated world since page script can
 * reassign `devicePixelRatio`, `innerWidth`, and `innerHeight` in its own, and its page zoom.
 */
const readPageMetrics = async (cdp: CDPSession) => {
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
    worldName: "t3-preview-metrics",
  });
  let { cssVisualViewport } = await cdp.send("Page.getLayoutMetrics");
  // Desktop zoom applies asynchronously; bracket the CSS metrics to reject a torn read.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const zoom = cssVisualViewport.zoom ?? 1;
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: "({ ratio: devicePixelRatio, width: innerWidth, height: innerHeight })",
      contextId: executionContextId,
      returnByValue: true,
    });
    ({ cssVisualViewport } = await cdp.send("Page.getLayoutMetrics"));
    if ((cssVisualViewport.zoom ?? 1) === zoom) {
      const { ratio, width, height } = result.value as {
        readonly ratio: number;
        readonly width: number;
        readonly height: number;
      };
      return { ratio, width, height, zoom };
    }
  }
  throw new Error(
    "The page's zoom kept changing while the snapshot read its size. Try the snapshot again.",
  );
};

// Never pass a clip scale: Chromium mirrors the top-left of the page into a `backdrop-filter`
// in any capture it shrinks.
export const captureViewport = async (
  cdp: CDPSession,
  options: { readonly format: "png" | "jpeg"; readonly quality?: number },
) => {
  const capture = cdp.send("Page.captureScreenshot", {
    format: options.format,
    ...(options.quality === undefined ? {} : { quality: options.quality }),
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new PreviewHostOperationError({
            tag: "PreviewAutomationExecutionError",
            message:
              "The browser is not producing screenshot frames. For a desktop tab, show or restore the T3 Code window and try again.",
          }),
        ),
      SCREENSHOT_TIMEOUT_MS,
    );
  });
  // Hidden native guests can leave CDP captures pending forever. This deadline also
  // releases a viewer's still-capture lock, which an agent snapshot may be waiting for.
  const { data } = await Promise.race([capture, expired]).finally(() => clearTimeout(timer));
  return data;
};

export const captureFinalRecordingFrame = (cdp: CDPSession, quality: number) =>
  answered(
    cdp
      .send("Runtime.evaluate", {
        expression: finalRecordingPaintExpression(),
        awaitPromise: true,
      })
      .then(() => captureViewport(cdp, { format: "jpeg", quality })),
  );

const shrinkPng = async (cdp: CDPSession, png: string, scale: number) => {
  const size = readPngDimensions(png);
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
    worldName: "t3-preview-screenshot",
  });
  const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
    functionDeclaration: SHRINK_PNG_SCRIPT,
    executionContextId,
    arguments: [
      { value: png },
      { value: Math.round(size.width * scale) },
      { value: Math.round(size.height * scale) },
    ],
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error("The snapshot could not shrink its screenshot.");
  return result.value as string;
};

export type SnapshotInput = {
  readonly page: Page;
  readonly cdp: CDPSession;
  /** Headless pages render at the scale the server set; a desktop page at its display's. */
  readonly renderScale: number | "display";
  readonly fullScreenshot?: boolean | undefined;
  readonly consoleEntries: ReadonlyArray<PreviewAutomationConsoleEntry>;
  readonly networkEntries: ReadonlyArray<PreviewAutomationNetworkEntry>;
  readonly actionTimeline: PreviewAutomationSnapshot["actionTimeline"];
};

/** The scale a page renders at and its viewport in device-independent pixels. */
const renderingOf = async (input: SnapshotInput) => {
  if (input.renderScale !== "display") {
    const viewport = input.page.viewportSize() ?? { width: 1280, height: 800 };
    return { renderScale: input.renderScale, viewport };
  }
  // The display ratio a desktop page reports includes its page zoom, and its sizes are CSS pixels.
  const page = await readPageMetrics(input.cdp);
  return {
    renderScale: page.ratio / page.zoom,
    viewport: {
      width: Math.round(page.width * page.zoom),
      height: Math.round(page.height * page.zoom),
    },
  };
};

const makeStageTracker = (stages: SnapshotStages) => {
  const { running } = stages;
  return async <A>(stage: SnapshotStage, operation: () => Promise<A>) => {
    running.set(stage, (running.get(stage) ?? 0) + 1);
    try {
      const result = await operation();
      stages.timedOut.delete(stage);
      return result;
    } catch (cause) {
      if (isTimeout(cause)) stages.timedOut.add(stage);
      throw cause;
    } finally {
      const count = (running.get(stage) ?? 1) - 1;
      if (count === 0) running.delete(stage);
      else running.set(stage, count);
    }
  };
};

const checkUnreadFrames = async (
  input: SnapshotInput,
  readers: ReadonlyArray<{ readonly frames: ReadonlyArray<Frame> }>,
  after: ReadonlyArray<unknown>,
  tree: string,
  track: ReturnType<typeof makeStageTracker>,
) => {
  // Unread frames can expose values only if their content appears in the tree.
  const unread = readers.flatMap((reader, i) => (after[i] ? [] : reader.frames));
  const filled = /^\s*- iframe (?:\[active\] )?\[ref=(\S+?)\].*:$/gm;
  for (const [, ref] of unread.length ? tree.matchAll(filled) : []) {
    const iframe = await track("frames", () =>
      input.page.locator(`aria-ref=${ref}`).elementHandle({ timeout: 2_000 }),
    );
    if (!iframe) throw pageChanged();
    const frame = await track("frames", () => iframe.contentFrame());
    void iframe.dispose().catch(constVoid);
    if (frame && unread.includes(frame)) throw frameUnanswered();
  }
};

const capture = async (
  input: SnapshotInput,
  deadline: number,
  stages: SnapshotStages,
  metadataOnly: boolean,
) => {
  const track = makeStageTracker(stages);
  const { renderScale, viewport } = await track("metrics", () => renderingOf(input));
  // A late metrics reply must not begin a capture after viewers have resumed.
  if (Date.now() >= deadline) throw snapshotTimedOut();
  const scale = Math.min(1, MAX_SCREENSHOT_WIDTH / (viewport.width * renderScale));
  const state = refsFor(input.page);
  invalidateRefs(input.page);
  const generation = state.generation;
  const { readers, read } = await track("frames", () => openReaders(input.page, input.cdp));
  const before = await track("frames", () => read());
  // Bracket the tree with value reads to detect changes; await tree completion before retrying failed captures.
  const pageAndScreenshot = Promise.all([
    track(
      "page state",
      () =>
        input.page.evaluate(SNAPSHOT_SCRIPT) as Promise<
          Pick<PreviewAutomationSnapshot, "url" | "title" | "loading" | "visibleText">
        >,
    ),
    // A cheap real frame still sizes the screenshot; computing it from metrics drifted from the PNG.
    track("screenshot", () =>
      metadataOnly
        ? captureViewport(input.cdp, { format: "jpeg", quality: 10 }).then((data) => ({
            data,
            full: undefined,
          }))
        : captureViewport(input.cdp, { format: "png" }).then(async (full) =>
            scale < 1
              ? {
                  data: await shrinkPng(input.cdp, full, scale),
                  full: input.fullScreenshot ? full : undefined,
                }
              : { data: full, full: undefined },
          ),
    ),
  ]);
  void pageAndScreenshot.catch(constVoid);
  // Leaves time for the second read; a frame that never loads holds the tree until then.
  const tree = await track("accessibility tree", () =>
    input.page.ariaSnapshot({
      mode: "ai",
      boxes: true,
      timeout: Math.max(1, deadline - Date.now() - 2_000),
    }),
  );
  const after = await track("frames", () => read(before));
  // A value that changed meanwhile may be in the tree under neither reading.
  if (after.some((values, i) => values && JSON.stringify(values) !== JSON.stringify(before[i])))
    throw pageChanged();
  const dotted = buildDottedPattern(after.flatMap((values) => values ?? []));
  await checkUnreadFrames(input, readers, after, tree, track);
  const [page, { full, data }] = await pageAndScreenshot;
  if (state.generation !== generation) throw pageChanged();
  const mask = (text: string) => (dotted ? text.replace(dotted, MASKED_VALUE) : text);
  // Redacted before the cut, so a payload crossing it can't leave its start showing, and before
  // masking, which could hide the `data:` scheme behind a password value's dots.
  const redacted = withoutTreeDataPayloads(tree);
  const accessibilityTree = (dotted ? maskAriaSnapshotTree(redacted, dotted) : redacted)
    .slice(0, MAX_VISIBLE_TEXT_LENGTH)
    .replace(/\[ref=((?:f\d+)?e\d+)\]/g, (_match, nativeRef: string) => {
      const ref = `t3-${generation}-${nativeRef}`;
      state.refs.set(ref, nativeRef);
      return `[ref=${ref}]`;
    });
  return {
    ...page,
    url: withoutDataPayload(page.url),
    // Mask text before truncating so a value crossing the cut cannot leak its prefix.
    visibleText: mask(page.visibleText).slice(0, MAX_VISIBLE_TEXT_LENGTH),
    accessibilityTree,
    consoleEntries: [...input.consoleEntries],
    networkEntries: [...input.networkEntries],
    actionTimeline: [...input.actionTimeline],
    // Reports the size the PNG path would have shrunk to.
    screenshot: metadataOnly
      ? scaledSize(readJpegDimensions(data), scale)
      : { mimeType: "image/png" as const, data, ...readPngDimensions(data) },
    ...(full !== undefined ? { fullScreenshot: { data: full, ...readPngDimensions(full) } } : {}),
  };
};

/** Snapshots begun per page; observers' snapshots aren't queued, so two can overlap. */
const snapshotTurns = new WeakMap<Page, number>();

const runSnapshot = async (input: SnapshotInput, metadataOnly: boolean) => {
  const deadline = Date.now() + SNAPSHOT_TIMEOUT_MS;
  const stages: SnapshotStages = { running: new Map(), timedOut: new Set() };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(snapshotTimedOut(stages)), SNAPSHOT_TIMEOUT_MS);
  });
  const turn = (snapshotTurns.get(input.page) ?? 0) + 1;
  snapshotTurns.set(input.page, turn);
  // Retry only before the deadline and the next snapshot, whose refs a later retry would revoke.
  const captured = capture(input, deadline, stages, metadataOnly).catch((cause: unknown) =>
    Date.now() < deadline &&
    snapshotTurns.get(input.page) === turn &&
    !(cause instanceof DottedPatternTooLongError)
      ? capture(input, deadline, stages, metadataOnly)
      : Promise.reject(cause),
  );
  try {
    return await Promise.race([captured, expired]);
  } catch (cause) {
    throw isTimeout(cause) ? snapshotTimedOut(stages) : cause;
  } finally {
    clearTimeout(timer);
  }
};

export const snapshot = (input: SnapshotInput) =>
  runSnapshot(input, false) as Promise<PreviewAutomationSnapshot>;

export const snapshotMetadata = (input: SnapshotInput) =>
  runSnapshot(input, true) as Promise<PreviewAutomationSnapshotMetadata>;
