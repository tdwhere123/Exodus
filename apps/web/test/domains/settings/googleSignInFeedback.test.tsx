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

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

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
  preferences: { language: "en" as const, replyStyle: "balanced" as const, workingHours: "09:00 - 18:00" },
  activityDays: [],
};

function renderNotice(
  phase: "loading" | "unavailable" | "cancelled" | "error",
  notice: string,
) {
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
