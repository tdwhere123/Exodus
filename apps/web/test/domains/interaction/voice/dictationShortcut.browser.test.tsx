import { DEFAULT_CLIENT_SETTINGS } from "@exodus/contracts/host";
import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { VoiceDictationControl } from "~/domains/interaction/voice/VoiceDictationControl";
import { __setClientSettingsForTests } from "~/environments/settings/clientSettings";
import { render } from "../../../render";

it.each([
  { voiceShortcutMode: "hold", release: "tap" },
  { voiceShortcutMode: "hold", release: "blur" },
  { voiceShortcutMode: "toggle", release: "tap" },
  { voiceShortcutMode: "auto", release: "tap" },
  { voiceShortcutMode: "auto", release: "long" },
] as const)(
  "uses $voiceShortcutMode dictation on $release only within the composer",
  async ({ voiceShortcutMode, release }) => {
    using _settings = {
      [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
    };
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, voiceShortcutMode });
    const insert = vi.fn();
    const start = vi.fn();
    function Composer() {
      const host = useRef<HTMLDivElement>(null);
      const [active, setActive] = useState(false);
      return (
        <div ref={host}>
          <textarea />
          <VoiceDictationControl
            shortcutHost={host}
            status={active ? "recording" : "idle"}
            onStart={() => {
              start();
              setActive(true);
            }}
            onStop={() => {
              setActive(false);
              return " draft ";
            }}
            onCancel={() => setActive(false)}
            onInsertTranscript={insert}
          />
        </div>
      );
    }
    await using screen = await render(<Composer />);
    const input = screen.getByRole("textbox").element();
    const key = (type: string, repeat = false) =>
      new KeyboardEvent(type, {
        key: "D",
        code: "KeyD",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
        repeat,
      });
    document.body.dispatchEvent(key("keydown"));
    expect(start).not.toHaveBeenCalled();
    expect(input.dispatchEvent(key("keydown"))).toBe(false);
    await expect
      .poll(() => screen.container.querySelector('[data-state="recording"]'))
      .toBeTruthy();
    input.dispatchEvent(key("keydown", true));
    const up = key("keyup");
    if (release === "long") Object.defineProperty(up, "timeStamp", { value: up.timeStamp + 1000 });
    window.dispatchEvent(release === "blur" ? new Event("blur") : up);
    if (voiceShortcutMode !== "hold" && release === "tap") {
      expect(insert).not.toHaveBeenCalled();
      input.dispatchEvent(key("keydown"));
    }
    await expect.poll(() => insert.mock.calls).toEqual([["draft"]]);
    expect(start).toHaveBeenCalledTimes(1);
  },
);
