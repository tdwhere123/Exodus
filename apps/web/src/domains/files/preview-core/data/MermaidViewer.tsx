import type { RenderExpandedImage, RenderMermaid } from "../previewRenderers";
import { T, useGT } from "gt-react";
import { useState } from "react";

export default function MermaidViewer(props: {
  readonly text: string;
  readonly renderExpandedImage: RenderExpandedImage;
  readonly renderMermaid: RenderMermaid;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<string | null>(null);
  // Mermaid lays out DOM before sanitizing its SVG. Refuse resource and config
  // syntax before that pass so standalone files cannot initiate requests. Node
  // metadata is YAML, whose escaped/aliased image keys cannot be checked lexically.
  if (
    /%%\s*\{|^\s*---|<\/?[A-Za-z]|<[!?]|@\s*\{|\b(?:img|image)\s*:|url\s*\(|@import|(?:https?|data|blob|file):/im.test(
      props.text,
    )
  )
    return (
      <div role="alert" className="p-6 text-xs text-(color:--ex-text-muted)">
        <T>
          This diagram contains resource URLs, markup, node metadata, or custom configuration. Show
          Mermaid source to inspect it safely.
        </T>
      </div>
    );
  return (
    <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-auto p-6 [&_*]:animate-none!">
      {props.renderMermaid({ source: props.text, onExpand: setExpanded })}
      {expanded
        ? props.renderExpandedImage({
            src: expanded,
            name: gt("Mermaid diagram"),
            onClose: () => setExpanded(null),
          })
        : null}
    </div>
  );
}
