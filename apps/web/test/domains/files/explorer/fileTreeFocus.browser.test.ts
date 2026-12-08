import { describe, expect, it, vi } from "vite-plus/test";

import { followNarrowFileTreeFocus } from "~/domains/files/explorer/fileTreeFocus";

const destination = "file:example:records/one.csv";

function pane() {
  const element = document.createElement("div");
  element.dataset.exOutlet = "resources";
  element.dataset.paneId = "files";
  return element;
}

function portal(key: string) {
  const element = document.createElement("div");
  element.dataset.exKeepalivePortal = "";
  element.dataset.exViewIdentity = key;
  return element;
}

function disclosure(expanded = false) {
  const button = document.createElement("button");
  button.dataset.slot = "file-explorer-tree-toggle";
  button.textContent = "File tree";
  button.setAttribute("aria-expanded", String(expanded));
  return button;
}

function mount() {
  const root = document.createElement("div");
  const owningPane = pane();
  const siblingPane = pane();
  siblingPane.dataset.paneId = "other-files";
  const old = portal("file:example:README.md");
  const opener = disclosure(true);
  const row = document.createElement("button");
  row.textContent = "records/one.csv";
  old.append(opener, row);
  owningPane.append(old);
  root.append(owningPane, siblingPane);
  document.body.append(root);
  row.focus();
  return {
    owningPane,
    siblingPane,
    old,
    opener,
    [Symbol.dispose]: () => root.remove(),
  };
}

describe("file tree focus after replacing the active resource", () => {
  it("waits for the collapsed disclosure of exactly the new file in the same pane", async () => {
    using scene = mount();
    followNarrowFileTreeFocus(scene.opener, destination);
    // The source component restores its own opener before React replaces the portal.
    scene.opener.focus();
    scene.old.remove();

    const other = portal(destination);
    const otherToggle = disclosure();
    other.append(otherToggle);
    scene.siblingPane.append(other);
    const wrong = portal("file:example:records/two.csv");
    const wrongToggle = disclosure();
    wrong.append(wrongToggle);
    scene.owningPane.append(wrong);
    await Promise.resolve();
    expect(document.activeElement).toBe(document.body);

    const incoming = portal(destination);
    scene.owningPane.append(incoming);
    await Promise.resolve();
    const target = disclosure(true);
    incoming.append(target);
    await Promise.resolve();
    expect(document.activeElement).toBe(document.body);

    target.setAttribute("aria-expanded", "false");
    await Promise.resolve();
    expect(document.activeElement).toBe(target);
    target.blur();
    target.setAttribute("aria-expanded", "false");
    await Promise.resolve();
    expect(document.activeElement).toBe(document.body);
  });

  it("does not take back focus when the user moves to another pane", async () => {
    using scene = mount();
    followNarrowFileTreeFocus(scene.opener, destination);
    const other = disclosure();
    scene.siblingPane.append(other);
    other.focus();
    scene.old.remove();

    const incoming = portal(destination);
    incoming.append(disclosure());
    scene.owningPane.append(incoming);
    await Promise.resolve();
    expect(document.activeElement).toBe(other);
  });

  it("expires an unmatched handoff instead of focusing a later reopen", async () => {
    using scene = mount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      followNarrowFileTreeFocus(scene.opener, destination);
      scene.old.remove();
      await vi.advanceTimersByTimeAsync(1_001);
      const later = portal(destination);
      later.append(disclosure());
      scene.owningPane.append(later);
      await Promise.resolve();
      expect(document.activeElement).toBe(document.body);
    } finally {
      vi.useRealTimers();
    }
  });
});
