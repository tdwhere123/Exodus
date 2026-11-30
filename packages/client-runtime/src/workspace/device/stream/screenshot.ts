import { msg } from "gt-i18n";
import { type MarkedText, markedTextEnglish } from "../../../host/diagnostics/translatable.ts";
import * as Schema from "effect/Schema";

export class DeviceScreenshotError extends Schema.TaggedError<DeviceScreenshotError>()(
  "DeviceScreenshotError",
  { status: Schema.Number },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg("Screenshot capture failed ({status}). Try again.", { status: String(this.status) }),
    ];
  }
}
