import { describe, expect, it, vi } from "vite-plus/test";

import { reserveGoogleSignInPopup } from "~/domains/settings/connected/googleSignIn/popup";

const authUrl = "https://accounts.google.com/o/oauth2/v2/auth?state=synthetic";

function blankTab() {
  const anchor = {
    href: "",
    target: "",
    rel: "",
    referrerPolicy: "",
    click: vi.fn(),
    remove: vi.fn(),
  };
  const document = {
    createElement: vi.fn(() => anchor),
    body: { append: vi.fn() },
  };
  const tab = {
    closed: false,
    opener: {},
    location: { href: "about:blank" },
    document,
    close: vi.fn(),
  };
  const open = vi.fn(() => tab as unknown as Window);
  return { tab, open, anchor };
}

describe("browser-only Google sign-in tab", () => {
  it("detects a blocked reservation without attempting navigation", () => {
    const open = vi.fn(() => null);
    expect(reserveGoogleSignInPopup({ open })).toBeNull();
    expect(open).toHaveBeenCalledExactlyOnceWith("", "_blank");
  });

  it("detaches immediately and navigates the same marked tab without a referrer", () => {
    const { tab, open, anchor } = blankTab();
    const popup = reserveGoogleSignInPopup({ open });
    expect(tab.opener).toBeNull();
    expect(anchor.click).not.toHaveBeenCalled();
    expect(popup?.openAuthorization(authUrl)).toBe(true);
    expect(open).toHaveBeenCalledOnce();
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(anchor).toMatchObject({
      href: authUrl,
      target: "_self",
      rel: "noreferrer noopener",
      referrerPolicy: "no-referrer",
    });
    popup?.discard();
    expect(tab.close).not.toHaveBeenCalled();
  });

  it("does not hand off an unexpected authorization URL or a stale reservation", () => {
    const { tab, open, anchor } = blankTab();
    const popup = reserveGoogleSignInPopup({ open });
    expect(popup?.openAuthorization("https://accounts.example.invalid/oauth")).toBe(false);
    expect(popup?.openAuthorization("https://accounts.google.com/elsewhere")).toBe(false);
    popup?.discard();
    expect(tab.close).toHaveBeenCalledOnce();
    expect(popup?.openAuthorization(authUrl)).toBe(false);
    expect(anchor.click).not.toHaveBeenCalled();
  });

  it("leaves a closed or repurposed tab alone, and lets the next click reserve another tab", () => {
    for (const closed of [true, false]) {
      const { tab, open, anchor } = blankTab();
      const popup = reserveGoogleSignInPopup({ open });
      if (closed) tab.closed = true;
      else tab.location.href = "https://example.invalid/";
      expect(popup?.openAuthorization(authUrl)).toBe(false);
      popup?.discard();
      expect(anchor.click).not.toHaveBeenCalled();
      expect(tab.close).not.toHaveBeenCalled();
      const retry = blankTab();
      expect(reserveGoogleSignInPopup(retry)?.openAuthorization(authUrl)).toBe(true);
      expect(retry.anchor.click).toHaveBeenCalledOnce();
    }
  });
});
