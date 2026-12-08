import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { PersonalCenterSection } from "~/domains/settings/PersonalCenterSection";
import {
  feedbackForProfileRead,
  feedbackForSignInOutcome,
  feedbackForSignInStart,
  feedbackForSignInTimeout,
  feedbackForWaitPollFailure,
} from "~/domains/settings/connected/googleSignInFeedback";
import zh from "~/i18n/translations/zh.json";

initializeGT({ defaultLocale: "en", locales: ["en", "zh"], loadTranslations: async () => ({}) });

const profile = {
  displayName: "Ada",
  handle: "ada",
  bio: "Engineer",
  googleAccount: { signedIn: false as const },
  stats: {
    joinedAt: "2026-01-01",
    daysTogether: 30,
    currentStreakDays: 5,
    conversationCount: 12,
    totalTokens: 120_000,
    tokensWindowLabel: "Tokens (30d)",
  },
  preferences: {
    language: "en" as const,
    replyStyle: "balanced" as const,
    workingHours: "09:00 - 18:00",
  },
  activityDays: [],
};

function renderNotice(phase: "loading" | "unavailable" | "cancelled" | "error", notice: string) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <PersonalCenterSection
        googleSignInNotice={notice}
        googleSignInPhase={phase}
        onSignInGoogle={() => {}}
        profile={profile}
      />
    </GTProvider>,
  );
}

it("distinguishes Google sign-in loading, unavailable, cancel, and retryable error", () => {
  expect(
    feedbackForProfileRead({
      failed: true,
      signedIn: false,
      clientIdConfigured: false,
      checkFailed: "Could not check Google sign-in. Try again.",
    }),
  ).toEqual({ phase: "error", notice: "Could not check Google sign-in. Try again." });
  expect(
    feedbackForSignInStart({
      profileLoaded: false,
      profileFailed: false,
      clientIdConfigured: false,
      checking: "Checking Google sign-in…",
      checkFailed: "Could not check Google sign-in. Try again.",
      unavailable: "This build cannot sign in with Google.",
    }).phase,
  ).toBe("loading");
  expect(
    feedbackForSignInStart({
      profileLoaded: true,
      profileFailed: false,
      clientIdConfigured: false,
      checking: "Checking Google sign-in…",
      checkFailed: "Could not check Google sign-in. Try again.",
      unavailable: "This build cannot sign in with Google.",
    }),
  ).toEqual({ phase: "unavailable", notice: "This build cannot sign in with Google." });
  expect(feedbackForSignInTimeout("Google sign-in timed out. You can try again.").phase).toBe(
    "cancelled",
  );
  expect(feedbackForWaitPollFailure("Could not check Google sign-in. Try again.")).toEqual({
    phase: "waiting",
    notice: "Could not check Google sign-in. Try again.",
  });
  expect(
    feedbackForSignInOutcome({
      ok: false,
      reason: "cancelled",
      cancelled: "Google sign-in was cancelled.",
      unavailable: "This build cannot sign in with Google.",
      failed: "Could not sign in with Google. Try again.",
    }).notice,
  ).toBe("Google sign-in was cancelled.");
  expect(
    feedbackForSignInOutcome({
      ok: false,
      reason: "error",
      error: "Could not sign in with Google. Try again.",
      cancelled: "Google sign-in was cancelled.",
      unavailable: "This build cannot sign in with Google.",
      failed: "Could not sign in with Google. Try again.",
    }).phase,
  ).toBe("error");

  expect(renderNotice("loading", "Checking Google sign-in…")).toContain(
    'data-google-sign-in="loading"',
  );
  expect(renderNotice("unavailable", "This build cannot sign in with Google.")).toContain(
    'data-google-sign-in="unavailable"',
  );
  expect(renderNotice("cancelled", "Google sign-in timed out. You can try again.")).toContain(
    'data-google-sign-in="cancelled"',
  );
  const failed = renderNotice("error", "Could not check Google sign-in. Try again.");
  expect(failed).toContain('data-google-sign-in="error"');
  expect(failed).toContain('role="alert"');
  expect(failed).not.toContain("Desktop Client ID");
});

it("uses Chinese copy throughout Google's personal sign-in flow", () => {
  const html = renderToStaticMarkup(
    <GTProvider locale="zh" translations={{ zh }}>
      <PersonalCenterSection googleSignInPending onSignInGoogle={() => {}} profile={profile} />
    </GTProvider>,
  );
  expect(html).toContain("等待 Google 登录");
  expect(html).not.toContain("Waiting for Google sign-in");
  expect(zh).toMatchObject({
    "79a0c1ffd1bafdb8": "正在检查 Google 登录状态…",
    "43a09e9394113a35": "无法检查 Google 登录状态，请重试。",
    "23b2dde074a1c994": "Google 登录已超时，可以重试。",
    "79acd2defc4acc48": "已取消 Google 登录。",
    "84b6a00523221f08": "此版本暂不支持 Google 登录。",
    "9fdc550ea78089f3": "无法使用 Google 登录，请重试。",
  });
});
