import { describe, expect, it } from "vite-plus/test";

import { buildGoogleClients, desktopGoogleClients } from "./desktopGoogleClients.ts";

const gmail = "mail-fixture.apps.googleusercontent.com";
const calendar = "calendar-fixture.apps.googleusercontent.com";

describe("Desktop public Google clients", () => {
  it("requires explicit packaging opt-in and keeps the clients separate", () => {
    const env = {
      EXODUS_GMAIL_OAUTH_CLIENT_ID: gmail,
      EXODUS_GMAIL_OAUTH_ACCESS_TOKEN: "not-public",
      EXODUS_BUILD_GMAIL_OAUTH_CLIENT_SECRET: "not-public",
    };
    expect(buildGoogleClients(env)).toEqual({});
    const packaged = buildGoogleClients({ ...env, EXODUS_BUILD_GMAIL_OAUTH_CLIENT_ID: gmail });
    expect(packaged).toEqual({ EXODUS_GMAIL_OAUTH_CLIENT_ID: gmail });
    expect(desktopGoogleClients(env, packaged)).toEqual({
      EXODUS_GMAIL_OAUTH_CLIENT_ID: gmail,
    });
  });

  it("ships only the explicit public Calendar ID, never Gmail fallbacks", () => {
    const built = buildGoogleClients({
      EXODUS_BUILD_CALENDAR_OAUTH_CLIENT_ID: calendar,
      EXODUS_CALENDAR_OAUTH_CLIENT_SECRET: "not-public",
      EXODUS_BUILD_CALENDAR_OAUTH_REFRESH_TOKEN: "not-public",
    });
    expect(built).toEqual({ EXODUS_CALENDAR_OAUTH_CLIENT_ID: calendar });
    expect(desktopGoogleClients({ EXODUS_GMAIL_OAUTH_CLIENT_ID: gmail }, built)).toEqual({
      ...built,
      EXODUS_GMAIL_OAUTH_CLIENT_ID: gmail,
    });
    expect(desktopGoogleClients({ EXODUS_CALENDAR_OAUTH_CLIENT_ID: "invalid" }, built)).toEqual({});
  });

  it("rejects malformed build values without echoing them and never falls back on a bad override", () => {
    const packaged = buildGoogleClients({ EXODUS_BUILD_GMAIL_OAUTH_CLIENT_ID: gmail });
    for (const value of ["private-value", gmail + "/path", "a".repeat(260) + "." + gmail]) {
      expect(() => buildGoogleClients({ EXODUS_BUILD_GMAIL_OAUTH_CLIENT_ID: value })).toThrow(
        "Invalid public Desktop OAuth client ID: EXODUS_BUILD_GMAIL_OAUTH_CLIENT_ID",
      );
      expect(desktopGoogleClients({ EXODUS_GMAIL_OAUTH_CLIENT_ID: value }, packaged)).toEqual({});
    }
    expect(desktopGoogleClients({ EXODUS_GMAIL_OAUTH_CLIENT_ID: calendar }, packaged)).toEqual({
      EXODUS_GMAIL_OAUTH_CLIENT_ID: calendar,
    });
  });
});
