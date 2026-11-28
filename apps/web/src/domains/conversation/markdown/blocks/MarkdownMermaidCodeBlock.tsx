import { useGT } from "gt-react";
import { Suspense, use, useState, type ReactNode } from "react";

import { Code, FlowArrow } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";

import { findRevealRef, MarkdownFindContext } from "../pipeline/markdownFindContext";
import { MarkdownHostContext } from "../pipeline/markdownHostContext";
import { MarkdownCodeBlock, MarkdownErrorBoundary } from "./MarkdownCodeBlock";

export function MarkdownMermaidCodeBlock({
  code,
  fenceTitle,
  theme,
  isStreaming,
  onExpand,
  renderDiagram,
  children,
}: {
  code: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  isStreaming: boolean;
  onExpand: (imageUrl: string) => void;
  renderDiagram?:
    | ((props: {
        readonly source: string;
        readonly theme: "light" | "dark";
        readonly onExpand: (imageUrl: string) => void;
      }) => ReactNode)
    | undefined;
  children: ReactNode;
}) {
  const gt = useGT();
  const host = use(MarkdownHostContext);
  const [showCode, setShowCode] = useState(false);
  const searching = use(MarkdownFindContext);
  const revealSource = () => setShowCode(true);
  const sourceRevealRef = findRevealRef(revealSource);
  const diagramRenderer = renderDiagram ?? host?.renderMermaidDiagram;
  const showDiagram =
    !showCode && !isStreaming && code.trim().length > 0 && diagramRenderer !== undefined;
  const toggleLabel = showCode ? gt("Show diagram") : gt("Show code");
  return (
    <MarkdownCodeBlock
      code={code}
      language="mermaid"
      fenceTitle={fenceTitle}
      theme={theme}
      isStreaming={isStreaming}
      canWrap={!showDiagram}
      diagram={showDiagram}
      viewToggle={
        isStreaming || diagramRenderer === undefined ? null : (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  onClick={() => setShowCode((value) => !value)}
                  aria-label={toggleLabel}
                />
              }
            >
              {showCode ? <FlowArrow className="size-3" /> : <Code className="size-3" />}
            </TooltipTrigger>
            <TooltipPopup side="top">{toggleLabel}</TooltipPopup>
          </Tooltip>
        )
      }
    >
      {showDiagram ? (
        <MarkdownErrorBoundary resetKeys={[code, theme]} fallback={children}>
          <Suspense
            fallback={
              <pre className="invisible" aria-hidden>
                {code}
              </pre>
            }
          >
            {diagramRenderer({ source: code, theme, onExpand })}
          </Suspense>
          {searching ? (
            <pre ref={sourceRevealRef} hidden aria-hidden>
              {code}
            </pre>
          ) : null}
        </MarkdownErrorBoundary>
      ) : (
        children
      )}
    </MarkdownCodeBlock>
  );
}
