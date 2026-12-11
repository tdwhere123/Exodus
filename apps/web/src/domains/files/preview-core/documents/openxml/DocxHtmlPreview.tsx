import { formatAttachmentSize } from "@exodus/client-runtime/content";
import { T, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";
import { FileSurfaceNotice } from "~/domains/files/preview-core/fileSurfaceChrome";
import DocumentPages from "../DocumentPages";
import { sanitizeDocxHtml } from "./docxSanitizer";

export default function DocxHtmlPreview(props: {
  readonly html: string;
  readonly name: string;
  readonly truncated: boolean;
  readonly sizeBytes?: number | undefined;
  readonly actions?: ReactNode;
  readonly notice?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const sanitizedHtml = sanitizeDocxHtml(props.html);
  const sizeDetails =
    props.sizeBytes !== undefined
      ? props.sizeBytes === 0
        ? gt("0 bytes")
        : formatAttachmentSize(props.sizeBytes, messages)
      : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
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
      <DocumentPages
        html={sanitizedHtml}
        name={props.name}
        {...(sizeDetails !== undefined ? { details: sizeDetails } : {})}
        {...(props.actions !== undefined ? { actions: props.actions } : {})}
      />
    </div>
  );
}
