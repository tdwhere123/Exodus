import "~/ui/surfaces/codeblock.css";
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from "@tiptap/react";

import { languageOfInfoString, withInfoStringLanguage } from "./composer-code-languages";

import { ComposerCodeBlockLanguagePicker } from "./ComposerCodeBlockLanguagePicker";

export function ComposerCodeBlockNodeView({
  node,
  editor,
  getPos,
  updateAttributes,
}: NodeViewProps) {
  const info = typeof node.attrs.language === "string" ? node.attrs.language : "";
  const language = languageOfInfoString(info);

  const changeLanguage = (next: string) => {
    updateAttributes({ language: withInfoStringLanguage(info, next) });
    const position = getPos();
    if (typeof position === "number") {
      editor
        .chain()
        .focus(position + 1 + node.content.size)
        .run();
    }
  };

  return (
    <NodeViewWrapper
      dir="ltr"
      data-codeblock-part="frame"
      className="my-2 overflow-hidden rounded-(--ex-radius-row) border border-(--ex-border) bg-(--ex-code-bg) text-start leading-snug"
      data-language={language || "text"}
      data-wrap="true"
    >
      <div contentEditable={false} data-codeblock-part="header" className="px-2 pt-1 select-none">
        <ComposerCodeBlockLanguagePicker
          language={language}
          disabled={!editor.isEditable}
          onChange={changeLanguage}
        />
      </div>
      <div data-codeblock-part="highlight">
        <pre className="max-w-full overflow-x-auto px-3 pt-1 pb-2">
          <NodeViewContent<"code">
            as="code"
            className="block min-h-[1lh] font-(family-name:--ex-font-mono) whitespace-pre-wrap text-inherit [overflow-wrap:anywhere]"
          />
        </pre>
      </div>
    </NodeViewWrapper>
  );
}
