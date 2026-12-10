import type { PreviewViewportSetting } from "@exodus/contracts/workspace";

export type PreviewNavStatus =
  | { kind: "Idle" }
  | { kind: "Loading"; url: string; title: string }
  | { kind: "Success"; url: string; title: string }
  | {
      kind: "LoadFailed";
      url: string;
      title: string;
      code: number;
      description: string;
    };

export const ERR_ABORTED_CODE = -3;
export const ERR_ABORTED_DESCRIPTION = "ERR_ABORTED";

export const NET_ERROR_CODES: Readonly<Record<string, number>> = {
  ERR_FAILED: -2,
  ERR_TIMED_OUT: -7,
  ERR_CONNECTION_CLOSED: -100,
  ERR_CONNECTION_RESET: -101,
  ERR_CONNECTION_REFUSED: -102,
  ERR_NAME_NOT_RESOLVED: -105,
  ERR_INTERNET_DISCONNECTED: -106,
  ERR_ADDRESS_UNREACHABLE: -109,
  ERR_CERT_AUTHORITY_INVALID: -202,
  ERR_EMPTY_RESPONSE: -324,
};

export const parseNetError = (
  errorText: string,
): { readonly description: string; readonly code: number } => {
  // Names can hold digits, as in ERR_HTTP2_PROTOCOL_ERROR.
  const description = /ERR_[A-Z\d_]+/.exec(errorText)?.[0] ?? errorText;
  return { description, code: NET_ERROR_CODES[description] ?? -2 };
};

export const isAbortedNetError = (code: number, description?: string | null): boolean =>
  code === ERR_ABORTED_CODE || description === ERR_ABORTED_DESCRIPTION;

export const computeDesktopNavStatus = (input: {
  readonly url: string;
  readonly title: string;
  readonly isLoadingMainFrame: boolean;
}): PreviewNavStatus => {
  if (input.url === "" || input.url === "about:blank") return { kind: "Idle" };
  // isLoading() includes late iframes whose completion may never clear the tab's loading bar.
  if (input.isLoadingMainFrame) {
    return { kind: "Loading", url: input.url, title: input.title };
  }
  return { kind: "Success", url: input.url, title: input.title };
};

/**
 * `did-stop-loading` follows `did-fail-load` without proving successful navigation,
 * so keep the prior load failure intact when the failure is preserved across stops.
 */
export const reconcileDesktopNavStatus = (
  preserveLoadFailure: boolean,
  current: PreviewNavStatus,
  computed: PreviewNavStatus,
): PreviewNavStatus =>
  preserveLoadFailure && current.kind === "LoadFailed" && computed.kind === "Success"
    ? current
    : computed;

const PREVIEW_ZOOM_LEVELS: ReadonlyArray<number> = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0,
];

export const DEFAULT_PREVIEW_ZOOM_FACTOR = 1.0;
export const PREVIEW_ZOOM_EPSILON = 0.001;

const findZoomStep = (current: number): number => {
  const index = PREVIEW_ZOOM_LEVELS.findIndex(
    (level) => Math.abs(level - current) < PREVIEW_ZOOM_EPSILON || level > current,
  );
  if (index < 0) return PREVIEW_ZOOM_LEVELS.length - 1;
  return Math.abs(PREVIEW_ZOOM_LEVELS[index]! - current) < PREVIEW_ZOOM_EPSILON ? index : index - 1;
};

export const normalizePreviewZoomFactor = (value: number | undefined): number => {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_PREVIEW_ZOOM_FACTOR;
  let closest = PREVIEW_ZOOM_LEVELS[0]!;
  for (const level of PREVIEW_ZOOM_LEVELS) {
    if (Math.abs(level - value) < Math.abs(closest - value)) closest = level;
  }
  return closest;
};

export const nextPreviewZoomLevel = (current: number, direction: "in" | "out"): number => {
  const step = findZoomStep(current);
  if (direction === "in") {
    return PREVIEW_ZOOM_LEVELS[Math.min(step + 1, PREVIEW_ZOOM_LEVELS.length - 1)] ?? current;
  }
  return PREVIEW_ZOOM_LEVELS[Math.max(step - 1, 0)] ?? current;
};

export const PREVIEW_RENDER_SCALE = 2;
export const PREVIEW_UNATTACHED_FILL_VIEWPORT = { width: 1280, height: 800 } as const;
export const PREVIEW_NAVIGATION_TIMEOUT_MS = 15_000;
export const PREVIEW_PAGE_CLOSE_GRACE_MS = 5_000;
export const PREVIEW_AGENT_TAB_LIMIT = 8;
export const PREVIEW_SERVER_TAB_LIMIT = 32;
export const PREVIEW_AGENT_TAB_IDLE_MS = 30 * 60 * 1000;
export const PREVIEW_ABORTED_NAVIGATION_DOWNLOAD_WAIT_MS = 5_000;
export const PREVIEW_BUSY_PAGE_PROBE_MS = 1_000;
export const PREVIEW_CAPTURE_PAGE_RETRY_ATTEMPTS = 3;
export const PREVIEW_CAPTURE_PAGE_RETRY_DELAY_MS = 120;
export const PREVIEW_CAPTURE_PAGE_ATTEMPT_TIMEOUT_MS = 1_000;
export const PREVIEW_TITLE_LIMIT = 512;
export const PREVIEW_URL_MAX_LENGTH = 2048;

export const previewTabKey = (threadId: string, tabId: string) => `${threadId}\u0000${tabId}`;

export const previewViewportSettingsEqual = (
  left: PreviewViewportSetting,
  right: PreviewViewportSetting,
) =>
  left._tag === right._tag &&
  (left._tag === "fill" ||
    (right._tag !== "fill" && left.width === right.width && left.height === right.height));

export const fixedPreviewViewportSize = (setting: PreviewViewportSetting) =>
  setting._tag === "fill" ? null : { width: setting.width, height: setting.height };
