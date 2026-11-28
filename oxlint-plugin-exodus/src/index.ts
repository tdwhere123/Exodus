import { definePlugin } from "@oxlint/plugins";

import maxSettingsDescriptionLength from "./rules/ui/max-settings-description-length.ts";
import namespaceNodeImports from "./rules/effect/namespace-node-imports.ts";
import noDomTestEnvironment from "./rules/testing/no-dom-test-environment.ts";
import noEmDashCopy from "./rules/ui/no-em-dash-copy.ts";
import noFrameWaitsInBrowserTests from "./rules/testing/no-frame-waits-in-browser-tests.ts";
import noGlobalProcessRuntime from "./rules/effect/no-global-process-runtime.ts";
import noHardcodedColorLiterals from "./rules/design/no-hardcoded-color-literals.ts";
import noHermesUnsupportedApis from "./rules/mobile/no-hermes-unsupported-apis.ts";
import noHooklessUseFunction from "./rules/ui/no-hookless-use-function.ts";
import noInlineSchemaCompile from "./rules/effect/no-inline-schema-compile.ts";
import noLowValueComments from "./rules/effect/no-low-value-comments.ts";
import noManualMemo from "./rules/ui/no-manual-memo.ts";
import noManualEffectRuntimeInTests from "./rules/testing/no-manual-effect-runtime-in-tests.ts";
import noMobileUniwindThemeEscapeHatches from "./rules/mobile/no-mobile-uniwind-theme-escape-hatches.ts";
import noAmbiguousDetailNavigation from "./rules/mobile/no-ambiguous-detail-navigation.ts";
import noMobilePullRequestGlyphLiterals from "./rules/mobile/no-mobile-pull-request-glyph-literals.ts";
import noNativeTitleTooltip from "./rules/ui/no-native-title-tooltip.ts";
import noSparklesIcon from "./rules/ui/no-sparkles-icon.ts";
import noUnreasonedStateSync from "./rules/ui/no-unreasoned-state-sync.ts";
import noUntranslatedCopy from "./rules/ui/no-untranslated-copy.ts";
import requireRegisteredListScroll from "./rules/mobile/require-registered-list-scroll.ts";
import noOutsetStateIndicators from "./rules/ui/no-outset-state-indicators.ts";
import noPollingLoopInTests from "./rules/testing/no-polling-loop-in-tests.ts";
import noRawMcpRegistration from "./rules/effect/no-raw-mcp-registration.ts";
import noRawResizeObserver from "./rules/ui/no-raw-resize-observer.ts";
import noRealTimeWaitInTests from "./rules/testing/no-real-time-wait-in-tests.ts";
import noTestInLoop from "./rules/testing/no-test-in-loop.ts";
import noTestTimeoutOrUnreasonedSkip from "./rules/testing/no-test-timeout-or-unreasoned-skip.ts";
import noRpcPermissionBypass from "./rules/effect/no-rpc-permission-bypass.ts";
import noUnscopedHas from "./rules/ui/no-unscoped-has.ts";
import noWallClockInTests from "./rules/testing/no-wall-clock-in-tests.ts";
import preferCatchTags from "./rules/effect/prefer-catch-tags.ts";
import preferEffectFn from "./rules/effect/prefer-effect-fn.ts";
import requireCenteredScrollGutter from "./rules/ui/require-centered-scroll-gutter.ts";
import requireDisposableRender from "./rules/testing/require-disposable-render.ts";
import requireSuppressionReason from "./rules/effect/require-suppression-reason.ts";

export default definePlugin({
  meta: {
    name: "exodus",
  },
  rules: {
    "max-settings-description-length": maxSettingsDescriptionLength,
    "namespace-node-imports": namespaceNodeImports,
    "no-dom-test-environment": noDomTestEnvironment,
    "no-em-dash-copy": noEmDashCopy,
    "no-frame-waits-in-browser-tests": noFrameWaitsInBrowserTests,
    "no-global-process-runtime": noGlobalProcessRuntime,
    "no-hardcoded-color-literals": noHardcodedColorLiterals,
    "no-hermes-unsupported-apis": noHermesUnsupportedApis,
    "no-hookless-use-function": noHooklessUseFunction,
    "no-inline-schema-compile": noInlineSchemaCompile,
    "no-low-value-comments": noLowValueComments,
    "no-manual-effect-runtime-in-tests": noManualEffectRuntimeInTests,
    "no-manual-memo": noManualMemo,
    "no-mobile-uniwind-theme-escape-hatches": noMobileUniwindThemeEscapeHatches,
    "no-ambiguous-detail-navigation": noAmbiguousDetailNavigation,
    "no-mobile-pull-request-glyph-literals": noMobilePullRequestGlyphLiterals,
    "no-native-title-tooltip": noNativeTitleTooltip,
    "no-sparkles-icon": noSparklesIcon,
    "no-unreasoned-state-sync": noUnreasonedStateSync,
    "no-untranslated-copy": noUntranslatedCopy,
    "require-registered-list-scroll": requireRegisteredListScroll,
    "no-outset-state-indicators": noOutsetStateIndicators,
    "no-polling-loop-in-tests": noPollingLoopInTests,
    "no-raw-mcp-registration": noRawMcpRegistration,
    "no-raw-resize-observer": noRawResizeObserver,
    "no-real-time-wait-in-tests": noRealTimeWaitInTests,
    "no-test-in-loop": noTestInLoop,
    "no-test-timeout-or-unreasoned-skip": noTestTimeoutOrUnreasonedSkip,
    "no-rpc-permission-bypass": noRpcPermissionBypass,
    "no-unscoped-has": noUnscopedHas,
    "no-wall-clock-in-tests": noWallClockInTests,
    "prefer-catch-tags": preferCatchTags,
    "prefer-effect-fn": preferEffectFn,
    "require-centered-scroll-gutter": requireCenteredScrollGutter,
    "require-disposable-render": requireDisposableRender,
    "require-suppression-reason": requireSuppressionReason,
  },
});
