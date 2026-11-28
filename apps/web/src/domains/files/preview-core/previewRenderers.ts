import type { ReactNode } from "react";

export type RenderPreviewMarkdown = (input: {
  readonly text: string;
  readonly className: string;
  readonly inert?: boolean;
}) => ReactNode;

export type RenderDocumentFrame = (input: {
  readonly src: string;
  readonly title: string;
  readonly pdf: boolean;
  readonly htmlRender?: boolean;
  readonly documentKey?: string | undefined;
  readonly documentId?: string | undefined;
  readonly pdfActions?: ReactNode;
}) => ReactNode;

export type RenderExpandedImage = (input: {
  readonly src: string;
  readonly name: string;
  readonly mimeType?: string | undefined;
  readonly onClose: () => void;
}) => ReactNode;

export type RenderMermaid = (input: {
  readonly source: string;
  readonly onExpand: (src: string) => void;
}) => ReactNode;
