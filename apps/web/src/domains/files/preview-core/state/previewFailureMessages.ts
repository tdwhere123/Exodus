import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import { isZipError } from "@exodus/client-runtime/workspace/files/zip";

import { m, type MessageResolver } from "~/i18n/messages";

import { PREVIEW_FAILURE_MESSAGES } from "./previewFailureCatalog";
import { isPreviewError, type PreviewFailure } from "./previewFailure";

export function previewFailureText(failure: PreviewFailure, resolve: MessageResolver = m): string {
  return failure.code ? resolve(PREVIEW_FAILURE_MESSAGES[failure.code]) : failure.message;
}

export function previewErrorText(cause: unknown, fallback: string): string {
  if (isPreviewError(cause) || isZipError(cause)) return m(PREVIEW_FAILURE_MESSAGES[cause.code]);
  return errorDisplayMessage(cause, m) ?? fallback;
}
