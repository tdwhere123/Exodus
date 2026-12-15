import { describe, expect, it } from "vite-plus/test";

import { buildGoogleClients, desktopGoogleClients } from "./desktopGoogleClients.ts";

const profile = "profile-fixture.apps.googleusercontent.com";
const gmail = "mail-fixture.apps.googleusercontent.com";

describe("Desktop public Google clients", () => {
  it("requires explicit packaging opt-in and keeps the two clients separate", () => {
    const env = {
      EXODUS_GOOGLE_OAUTH_CLIENT_ID: profile,
      EXODUS_GOOGLE_OAUTH_CLIENT_SECRET: "not-public",
      EXODUS_GMAIL_OAUTH_ACCESS_TOKEN: "not-public",
      EXODUS_BUILD_GMAIL_OAUTH_CLIENT_SECRET: "not-public",
    };
    expect(buildGoogleClients(env)).toEqual({});
    const packaged = buildGoogleClients({ ...env, EXODUS_BUILD_GMAIL_OAUTH_CLIENT_ID: gmail });
    expect(packaged).toEqual({ EXODUS_GMAIL_OAUTH_CLIENT_ID: gmail });
    expect(desktopGoogleClients(env, packaged)).toEqual({
      EXODUS_GOOGLE_OAUTH_CLIENT_ID: profile,
      EXODUS_GMAIL_OAUTH_CLIENT_ID: gmail,
    });
  });

  it("rejects malformed build values without echoing them and never falls back on a bad override", () => {
    const packaged = buildGoogleClients({ EXODUS_BUILD_GOOGLE_OAUTH_CLIENT_ID: profile });
    for (const value of ["private-value", profile + "/path", "a".repeat(260) + "." + profile]) {
      expect(() => buildGoogleClients({ EXODUS_BUILD_GOOGLE_OAUTH_CLIENT_ID: value })).toThrow(
        "Invalid public Desktop OAuth client ID: EXODUS_BUILD_GOOGLE_OAUTH_CLIENT_ID",
      );
      expect(desktopGoogleClients({ EXODUS_GOOGLE_OAUTH_CLIENT_ID: value }, packaged)).toEqual({});
    }
    expect(desktopGoogleClients({ EXODUS_GOOGLE_OAUTH_CLIENT_ID: gmail }, packaged)).toEqual({
      EXODUS_GOOGLE_OAUTH_CLIENT_ID: gmail,
    });
  });
});
