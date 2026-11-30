import { describe, expect, it } from "vite-plus/test";

import { resolveClerkSignInProps } from "~/components/clerk/authRedirect";

describe("resolveClerkSignInProps", () => {
  it("removes a Clerk virtual pathname and callback params while preserving the desktop route", () => {
    expect(
      resolveClerkSignInProps(
        "exodus://app/CLERK-ROUTER/VIRTUAL/sign-up?__clerk_status=complete#/settings/connections",
        true,
      ),
    ).toEqual({
      forceRedirectUrl: "exodus://app/#/settings/connections",
      signUpForceRedirectUrl: "exodus://app/#/settings/connections",
    });
  });
});
