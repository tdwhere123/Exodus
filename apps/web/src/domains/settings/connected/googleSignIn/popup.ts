export interface GoogleSignInPopup {
  readonly openAuthorization: (authorizationUrl: string) => boolean;
  readonly discard: () => void;
}

/** Only reserves a blank tab while the initiating click still has browser activation. */
export function reserveGoogleSignInPopup(browser: Pick<Window, "open">): GoogleSignInPopup | null {
  let popup: Window | null = null;
  let blankDocument: Document | null = null;
  let handedOff = false;
  let discarded = false;

  const ownsBlankTab = (tab: Window) =>
    !tab.closed && tab.location.href === "about:blank" && tab.document === blankDocument;

  function discard() {
    discarded = true;
    try {
      if (popup && !handedOff && ownsBlankTab(popup)) popup.close();
    } catch {
      // A tab the user has navigated away from is no longer ours to close.
    }
  }

  try {
    // "noopener" can return null even when it opened a tab. Detach the opener
    // on this inert, same-origin document before using any authorization URL.
    popup = browser.open("", "_blank");
    if (!popup || popup.closed || popup.location.href !== "about:blank") return null;
    blankDocument = popup.document;
    popup.opener = null;
    if (popup.opener !== null) {
      discard();
      return null;
    }
  } catch {
    discard();
    return null;
  }

  return {
    openAuthorization(authorizationUrl) {
      try {
        const url = new URL(authorizationUrl);
        if (
          url.origin !== "https://accounts.google.com" ||
          url.pathname !== "/o/oauth2/v2/auth" ||
          url.username ||
          url.password ||
          discarded ||
          handedOff ||
          !popup ||
          !blankDocument ||
          !ownsBlankTab(popup) ||
          popup.opener !== null
        ) {
          return false;
        }
        // Target the existing reserved tab, not a second popup. Suppress the
        // referrer as the normal external-link path does with "noreferrer".
        const anchor = blankDocument.createElement("a");
        anchor.href = url.href;
        anchor.target = "_self";
        anchor.rel = "noreferrer noopener";
        anchor.referrerPolicy = "no-referrer";
        blankDocument.body.append(anchor);
        anchor.click();
        handedOff = true;
        anchor.remove();
        return true;
      } catch {
        return false;
      }
    },
    discard,
  };
}
