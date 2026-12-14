import { createContext, useLayoutEffect, useRef, type ReactNode } from "react";

import type { SelectionReference } from "../target/interactionTargetTypes";
import { fileLabel, type ExcerptSpan } from "./inlineSelection";
import { readRenderedMarkdownSpan } from "./renderedMarkdownSelection";

/** Independent composers can inspect quotes; a mounted timeline also lets a draft locate its source. */
export const DraftMessageJump = createContext<((selection: SelectionReference) => boolean) | null>(
  null,
);

export interface InlineSelectionSource {
  readonly kind: "file" | "message" | "attachment";
  readonly label: string;
  readonly path?: string | undefined;
  readonly projectId?: string | undefined;
  readonly conversationId?: string | undefined;
  readonly anchor?: string | undefined;
  readonly messageLocation?: SelectionReference["messageLocation"];
  readonly getText: () => string;
  readonly readRenderedSpan?:
    | ((root: HTMLElement, range: Range, source: string) => ExcerptSpan | null)
    | undefined;
  readonly readOffsets?:
    | (() => { readonly start: number; readonly end: number } | null | undefined)
    | undefined;
}

const sources = new WeakMap<HTMLElement, { readonly current: InlineSelectionSource }>();

export function readInlineSelectionSource(element: HTMLElement) {
  return sources.get(element)?.current ?? null;
}

export function fileInlineSelectionSource(input: {
  readonly path: string;
  readonly getText: () => string;
  readonly projectId?: string | undefined;
  readonly readOffsets?: InlineSelectionSource["readOffsets"];
  readonly readRenderedSpan?: InlineSelectionSource["readRenderedSpan"];
}): InlineSelectionSource {
  return {
    kind: "file",
    path: input.path,
    label: fileLabel(input.path),
    getText: input.getText,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.readOffsets ? { readOffsets: input.readOffsets } : {}),
    ...(input.readRenderedSpan ? { readRenderedSpan: input.readRenderedSpan } : {}),
  };
}

/** A rendered project Markdown preview with its own excerpt-to-source mapping. */
export function renderedMarkdownFileInlineSelectionSource(input: {
  readonly path: string;
  readonly getText: () => string;
  readonly projectId?: string | undefined;
}): InlineSelectionSource {
  return fileInlineSelectionSource({ ...input, readRenderedSpan: readRenderedMarkdownSpan });
}

/** A message attachment. It is not a project file, even when a workspace file has the same name. */
export function attachmentInlineSelectionSource(input: {
  readonly name: string;
  readonly getText: () => string;
  readonly readOffsets?: InlineSelectionSource["readOffsets"];
  readonly readRenderedSpan?: InlineSelectionSource["readRenderedSpan"];
}): InlineSelectionSource {
  return {
    kind: "attachment",
    label: fileLabel(input.name),
    getText: input.getText,
    ...(input.readOffsets ? { readOffsets: input.readOffsets } : {}),
  };
}

export function messageInlineSelectionSource(input: {
  readonly conversationId: string;
  readonly anchor: string;
  readonly messageLocation?: SelectionReference["messageLocation"];
  readonly getText: () => string;
  readonly label?: string | undefined;
}): InlineSelectionSource {
  const anchor = input.anchor.trim();
  return {
    kind: "message",
    readRenderedSpan: readRenderedMarkdownSpan,
    conversationId: input.conversationId,
    anchor,
    messageLocation: input.messageLocation,
    label: input.label?.trim() ?? "",
    getText: input.getText,
  };
}

export function InlineSelectionRoot({
  source,
  children,
}: {
  readonly source: InlineSelectionSource;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const sourceRef = useRef(source);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps the selection host pointed at the latest source
  useLayoutEffect(() => {
    sourceRef.current = source;
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- registers the live source for the window selection host
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    sources.set(element, sourceRef);
    return () => {
      sources.delete(element);
    };
  }, []);
  return (
    <div ref={ref} data-inline-selection="" className="contents">
      {children}
    </div>
  );
}
