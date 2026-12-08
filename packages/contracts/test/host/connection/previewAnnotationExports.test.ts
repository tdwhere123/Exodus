import * as host from "@exodus/contracts/host";
import { expect, expectTypeOf, it } from "vite-plus/test";

import * as annotation from "../../../src/host/connection/ipc/ipcDesktopPreviewAnnotation.ts";

const publicSchemas = [
  "DesktopPreviewAnnotationSendEnabledInputSchema",
  "DesktopPreviewAnnotationThemeInputSchema",
  "DesktopPreviewAnnotationThemeSchema",
  "DesktopPreviewAnnotationVoiceConfigSchema",
  "DesktopPreviewAnnotationVoiceEventSchema",
  "DesktopPreviewAnnotationVoiceStateSchema",
  "DesktopPreviewPickElementInputSchema",
  "PickedElementPayloadSchema",
  "PickedElementStackFrameSchema",
  "PreviewAnnotationElementTargetSchema",
  "PreviewAnnotationPayloadSchema",
  "PreviewAnnotationPointSchema",
  "PreviewAnnotationRectSchema",
  "PreviewAnnotationRegionTargetSchema",
  "PreviewAnnotationScreenshotSchema",
  "PreviewAnnotationStrokeTargetSchema",
  "PreviewAnnotationStyleChangeSchema",
  "PreviewAnnotationSubmissionResultSchema",
  "PreviewAnnotationSubmissionSchema",
] as const;

it("publishes the exact preview annotation schemas from their IPC owner", () => {
  expect(Object.keys(annotation).sort()).toEqual(publicSchemas);
  for (const name of publicSchemas) {
    expect(host[name]).toBe(annotation[name]);
  }
  expectTypeOf<host.PreviewAnnotationPayload>().toEqualTypeOf<annotation.PreviewAnnotationPayload>();
  expectTypeOf<host.DesktopPreviewAnnotationTheme>().toEqualTypeOf<annotation.DesktopPreviewAnnotationTheme>();
});
