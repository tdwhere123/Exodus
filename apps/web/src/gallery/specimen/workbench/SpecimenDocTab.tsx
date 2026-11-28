import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { WorkspaceEntryIcon } from "~/domains/files/preview-core/WorkspaceEntryIcon";
import { Code, Eye, PencilSimple, Stop } from "~/ui/icons";

import { neighbor, pick, type SpecimenContext } from "../specimenData";
import { NOTES_DOC_MARKDOWN, NOTES_DOC_PATH } from "../workbenchData";

const OVERLAY_TRANSITION = { duration: 0.24, ease: [0.22, 0.61, 0.36, 1] } as const;

export function SpecimenDocTab({ context }: { readonly context: SpecimenContext }) {
  const { appearance, locale } = context;
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [aiEditing, setAiEditing] = useState(true);
  const markdown = pick(NOTES_DOC_MARKDOWN, locale);
  const mira = neighbor("mira");

  return (
    <div data-sp="doc-tab">
      <div data-sp="file-head">
        <WorkspaceEntryIcon path={NOTES_DOC_PATH} theme={appearance} />
        <code>{NOTES_DOC_PATH}</code>
        <span data-sp="composer-spacer" />
        <button
          type="button"
          data-sp="doc-ai-toggle"
          aria-pressed={aiEditing}
          onClick={() => setAiEditing(!aiEditing)}
        >
          {pick(
            aiEditing
              ? { zh: "AI 编辑动效：开", en: "AI wave: on" }
              : { zh: "演示 AI 编辑", en: "Demo AI edit" },
            locale,
          )}
        </button>
        <div
          data-sp="segmented"
          role="group"
          aria-label={pick({ zh: "查看模式", en: "View mode" }, locale)}
        >
          <button
            type="button"
            aria-pressed={viewMode === "preview"}
            onClick={() => setViewMode("preview")}
          >
            <Eye aria-hidden size={12} />
            {pick({ zh: "预览", en: "Preview" }, locale)}
          </button>
          <button
            type="button"
            aria-pressed={viewMode === "source"}
            onClick={() => setViewMode("source")}
          >
            <Code aria-hidden size={12} />
            {pick({ zh: "源码", en: "Source" }, locale)}
          </button>
        </div>
      </div>

      <div data-sp="doc-stage" data-ai-editing={aiEditing || undefined}>
        <div data-sp="doc-scroll">
          {viewMode === "preview" ? (
            <article data-sp="doc-preview">
              <ChatMarkdown text={markdown} cwd={undefined} theme={appearance} />
            </article>
          ) : (
            <ol data-sp="code">
              {markdown.split("\n").map((line, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- source lines are positional
                <li key={index}>
                  <code>{line || " "}</code>
                </li>
              ))}
            </ol>
          )}
        </div>

        <AnimatePresence>
          {aiEditing ? (
            <motion.div
              key="ai-wave"
              data-sp="ai-wave-layer"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={OVERLAY_TRANSITION}
            >
              <div aria-hidden data-sp="ai-wave-glass" />
              <div aria-hidden data-sp="ai-wave-shimmer" />
              <motion.div
                role="status"
                data-sp="ai-wave-pill"
                data-ex-glass="dropdown"
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.96 }}
                transition={OVERLAY_TRANSITION}
              >
                <span data-sp="ai-wave-avatar" data-ex-avatar-stage="">
                  <img src={mira.headshot.src} alt="" />
                </span>
                <span aria-hidden data-sp="ai-wave-bars">
                  <span />
                  <span />
                  <span />
                </span>
                <span data-sp="ai-wave-label">
                  {pick(
                    { zh: "Mira 正在润色这份文档…", en: "Mira is editing this document…" },
                    locale,
                  )}
                </span>
                <button type="button" data-sp="ai-wave-action" onClick={() => setAiEditing(false)}>
                  <PencilSimple aria-hidden size={12} />
                  {pick({ zh: "接管编辑", en: "Take over" }, locale)}
                </button>
                <button
                  type="button"
                  data-sp="ai-wave-stop"
                  aria-label={pick({ zh: "停止 AI 编辑", en: "Stop AI edit" }, locale)}
                  onClick={() => setAiEditing(false)}
                >
                  <Stop aria-hidden size={11} weight="fill" />
                </button>
              </motion.div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
