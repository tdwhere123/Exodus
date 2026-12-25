/* oxlint-disable react/no-array-index-key -- Slide cards and blocks retain their deck source order. */
import { formatAttachmentSize } from "@exodus/client-runtime/content";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState, type ReactNode } from "react";
import { CaretLeft as ChevronLeftIcon, CaretRight as ChevronRightIcon } from "~/ui/icons";
import {
  FileSurfaceAction,
  FileSurfaceNotice,
  FILE_SURFACE_SUBHEADER_CLASS,
} from "~/domains/files/preview-core/fileSurfaceChrome";
import type { PptxSlide, PptxSlideBlock } from "../officePreviewProtocol";

function SlideBlockView(props: { readonly block: PptxSlideBlock }) {
  const { block } = props;
  switch (block.kind) {
    case "title":
      return (
        <h3 className="text-lg font-semibold leading-snug tracking-tight text-(--ex-document-ink) whitespace-pre-wrap break-words">
          {block.text}
        </h3>
      );
    case "subtitle":
      return (
        <p className="text-sm font-medium leading-relaxed text-(--ex-text-muted) whitespace-pre-wrap break-words">
          {block.text}
        </p>
      );
    case "paragraph":
      return (
        <p className="text-sm leading-relaxed text-(--ex-document-ink) whitespace-pre-wrap break-words">
          {block.text}
        </p>
      );
    case "list":
      return (
        <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-(--ex-document-ink)">
          {block.items.map((item, index) => (
            <li key={index} className="whitespace-pre-wrap break-words">
              {item}
            </li>
          ))}
        </ul>
      );
    case "table":
      return (
        <div className="overflow-x-auto rounded border border-(--ex-border)">
          <table className="w-full border-collapse text-xs text-(--ex-document-ink)">
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className={rowIndex === 0 ? "bg-(--ex-canvas) font-medium" : ""}>
                  {row.map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      className="border border-(--ex-border) px-2.5 py-1.5 align-top whitespace-pre-wrap break-words"
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "image":
      return (
        <figure className="flex justify-center">
          <img
            src={block.src}
            alt={block.alt}
            className="max-h-96 max-w-full rounded object-contain"
            loading="lazy"
          />
        </figure>
      );
  }
}

export default function PptxDeckPreview(props: {
  readonly width: number;
  readonly height: number;
  readonly slides: readonly PptxSlide[];
  readonly truncated: boolean;
  readonly sizeBytes?: number | undefined;
  readonly actions?: ReactNode;
  readonly notice?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [page, setPage] = useState(0);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const slideRefs = useRef(new Map<number, HTMLElement>());
  const activePage = page < props.slides.length ? page : 0;
  const aspectRatio = props.height > 0 ? props.width / props.height : 16 / 9;
  const sizeDetails =
    props.sizeBytes !== undefined
      ? ` · ${props.sizeBytes === 0 ? gt("0 bytes") : formatAttachmentSize(props.sizeBytes, messages)}`
      : "";

  const selectSlide = (index: number) => {
    const bounded = Math.max(0, Math.min(props.slides.length - 1, index));
    setPage(bounded);
    const node = slideRefs.current.get(bounded);
    const scroller = scrollerRef.current;
    if (node && scroller) {
      scroller.scrollTo({ top: node.offsetTop - 24, behavior: "smooth" });
    }
  };

  const syncScrollPage = () => {
    const scroller = scrollerRef.current;
    if (!scroller || props.slides.length === 0) return;
    if (
      scroller.scrollHeight > scroller.clientHeight &&
      scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1
    ) {
      setPage(props.slides.length - 1);
      return;
    }
    for (const [index, node] of [...slideRefs.current].sort(([a], [b]) => a - b)) {
      if (node.offsetTop + node.offsetHeight > scroller.scrollTop + 48) {
        setPage(index);
        break;
      }
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={FILE_SURFACE_SUBHEADER_CLASS}>
        <FileSurfaceAction
          label={gt("Previous slide")}
          disabled={activePage === 0}
          onPress={() => selectSlide(activePage - 1)}
        >
          <ChevronLeftIcon className="size-3.5" />
        </FileSurfaceAction>
        <span className="flex-1 text-center text-xs tabular-nums" aria-live="polite">
          {gt("Slide {page} of {count}", {
            page: String(activePage + 1),
            count: String(props.slides.length),
          })}
          {sizeDetails}
        </span>
        <FileSurfaceAction
          label={gt("Next slide")}
          disabled={activePage + 1 >= props.slides.length}
          onPress={() => selectSlide(activePage + 1)}
        >
          <ChevronRightIcon className="size-3.5" />
        </FileSurfaceAction>
        {props.actions}
      </div>
      <FileSurfaceNotice>
        {props.truncated ? (
          <>
            <T>Preview limited. Save it or open it in another app to read the full document.</T>
            {props.notice ? <> {props.notice}</> : null}
          </>
        ) : (
          (props.notice ?? (
            <T>Text and images. Layout and embedded objects may differ from the original.</T>
          ))
        )}
      </FileSurfaceNotice>
      <div
        ref={scrollerRef}
        onScroll={syncScrollPage}
        className="relative min-h-0 flex-1 overflow-auto bg-(--ex-surface-subtle)/60 scrollbar-gutter-both"
      >
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6">
          {props.slides.map((slide) => (
            <section
              key={slide.index}
              ref={(element) => {
                if (element) slideRefs.current.set(slide.index, element);
                else slideRefs.current.delete(slide.index);
              }}
              aria-label={gt("Slide {number}", { number: String(slide.index + 1) })}
              className="flex flex-col gap-2"
            >
              <article
                className={`relative flex w-full flex-col gap-4 rounded-md border border-(--ex-border) bg-(--ex-document-paper) p-6 shadow-sm ${
                  slide.hidden ? "opacity-65" : ""
                }`}
                style={{ minHeight: Math.round(Math.min(480, 640 / aspectRatio)) }}
              >
                <div className="flex items-center justify-between gap-2 text-2xs text-(--ex-text-muted) tabular-nums">
                  <span>{gt("Slide {number}", { number: String(slide.index + 1) })}</span>
                  {slide.hidden ? (
                    <span className="rounded bg-(--ex-surface-subtle) px-1.5 py-0.5 text-2xs">
                      <T>Hidden slide</T>
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-1 flex-col gap-3 select-text">
                  {slide.blocks.map((block, blockIndex) => (
                    <SlideBlockView key={blockIndex} block={block} />
                  ))}
                </div>
              </article>
              {slide.notes ? (
                <p
                  role="note"
                  aria-label={gt("Speaker notes")}
                  className="px-1 text-xs leading-relaxed text-(color:--ex-text-muted) select-text whitespace-pre-wrap break-words"
                >
                  {slide.notes}
                </p>
              ) : null}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
