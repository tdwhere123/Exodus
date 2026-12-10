import { describe, expect, it } from "@effect/vitest";

import {
  DottedPatternTooLongError,
  MASKED_VALUE,
  artifactSiteSlug,
  buildDottedPattern,
  computeAnnotationCropBounds,
  editingCommand,
  finalRecordingPaintExpression,
  hasVisibleAnnotationTargets,
  isPickedElementPayload,
  isPreviewAnnotationPayload,
  isPreviewEditingShortcut,
  isPreviewInputSignal,
  isPreviewRefreshShortcut,
  maskAriaSnapshotTree,
  normalizeCaptureRect,
  previewWindowOpenAction,
  readJpegDimensions,
  readPngDimensions,
  recordingEncoderScript,
  recordingFileExtension,
  recordingKeyLabel,
  recordingKeysAreSensitive,
  requestRecordingCaptureExpression,
  stillImagePaintProbeExpression,
  titleChangeScript,
  toKeyboardInputEvents,
  withoutDataPayload,
  withoutDataUrlsInText,
  withoutTreeDataPayloads,
} from "../src/page/index.ts";

describe("data URL and password redaction", () => {
  it("strips payload from data URLs while preserving safe schemes and valid media types", () => {
    expect(withoutDataPayload("https://example.com/path")).toBe("https://example.com/path");
    expect(withoutDataPayload("data:text/plain;base64,c2VjcmV0")).toBe("data:text/plain,…");
    expect(withoutDataPayload('"\u0007\n\t\\x64ata:image/png;base64,AAAA"')).toBe(
      "data:image/png,…",
    );
    expect(withoutDataPayload("data:not a media type,secret")).toBe("data:,…");
    expect(withoutDataUrlsInText("Blocked navigation to data:text/html,<script>1</script>")).toBe(
      "Blocked navigation to data:text/html,…",
    );
    expect(
      withoutTreeDataPayloads(
        [
          '- link "Logo" [ref=e1]:',
          "  - /url: data:image/svg+xml;base64,PHN2Zz4=",
          '  - /url: "https://example.com/logo.svg"',
        ].join("\n"),
      ),
    ).toBe(
      [
        '- link "Logo" [ref=e1]:',
        "  - /url: data:image/svg+xml,…",
        '  - /url: "https://example.com/logo.svg"',
      ].join("\n"),
    );
  });

  it("masks dotted password values without corrupting roles, attributes, or refs", () => {
    const pattern = buildDottedPattern(["sec", 'a"b', "it's secret", "line1\u0001line2"]);
    expect(pattern).toBeDefined();

    const masked = maskAriaSnapshotTree(
      [
        '- textbox "Secret" [ref=e1]: "sec" section',
        `- textbox "Multi" [ref=e2]: 'it''s secret' and "line1\\x01line2"`,
        '- textbox "Quoted" [ref=e3]: "a\\"b"',
      ].join("\n"),
      pattern!,
    );

    expect(masked).toContain(`[ref=e1]: "${MASKED_VALUE}" section`);
    expect(masked).toContain(`[ref=e2]: '${MASKED_VALUE}' and "${MASKED_VALUE}"`);
    expect(masked).toContain(`[ref=e3]: "${MASKED_VALUE}"`);
  });

  it("reads PNG and JPEG dimensions from encoded headers", () => {
    const pngHeader = new Uint8Array(24);
    pngHeader[16] = 0x00;
    pngHeader[17] = 0x00;
    pngHeader[18] = 0x05;
    pngHeader[19] = 0x00; // 1280
    pngHeader[20] = 0x00;
    pngHeader[21] = 0x00;
    pngHeader[22] = 0x02;
    pngHeader[23] = 0xd0; // 720
    expect(readPngDimensions(btoa(String.fromCharCode(...pngHeader)))).toEqual({
      width: 1280,
      height: 720,
    });

    const jpegBytes = new Uint8Array([
      0xff,
      0xd8, // SOI
      0xff,
      0xc0,
      0x00,
      0x07,
      0x08,
      0x01,
      0xe0,
      0x02,
      0x80, // SOF0: 640x480
      0xff,
      0xd9, // EOI
    ]);
    expect(readJpegDimensions(btoa(String.fromCharCode(...jpegBytes)))).toEqual({
      width: 640,
      height: 480,
    });
    expect(() => readJpegDimensions(btoa("not-jpeg"))).toThrowError("Invalid JPEG screenshot.");
  });

  it("constructs DottedPatternTooLongError cleanly", () => {
    const error = new DottedPatternTooLongError();
    expect(error.tag).toBe("PreviewAutomationExecutionError");
    expect(error.message).toContain("password field");
  });
});

describe("recording input redaction & encoder scripts", () => {
  it("treats passwords, nested shadow passwords, iframes, and custom elements as sensitive", () => {
    expect(
      recordingKeysAreSensitive({
        activeElement: { tagName: "INPUT", getAttribute: () => "password" },
      }),
    ).toBe(true);
    expect(
      recordingKeysAreSensitive({
        activeElement: {
          tagName: "DIV",
          getAttribute: () => null,
          shadowRoot: {
            activeElement: { tagName: "INPUT", getAttribute: () => "PASSWORD" },
          },
        },
      }),
    ).toBe(true);
    expect(
      recordingKeysAreSensitive({
        activeElement: { tagName: "MY-WIDGET", getAttribute: () => null },
      }),
    ).toBe(true);
    expect(
      recordingKeysAreSensitive({
        activeElement: { tagName: "IFRAME", getAttribute: () => null },
      }),
    ).toBe(true);
    expect(
      recordingKeysAreSensitive({
        activeElement: { tagName: "INPUT", getAttribute: () => "text" },
      }),
    ).toBe(false);
  });

  it("formats key press labels and builds encoder/page scripts", () => {
    expect(
      recordingKeyLabel(
        { key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true },
        true,
      ),
    ).toBe("⇧⌘K");
    expect(
      recordingKeyLabel(
        { key: "Enter", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false },
        false,
      ),
    ).toBe("Ctrl + ↵");
    expect(
      recordingKeyLabel(
        { key: "Dead", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false },
        false,
      ),
    ).toBeNull();

    const script = recordingEncoderScript(30, 1024 * 1024);
    expect(script).toContain("__t3Recorder");
    expect(script).toContain("1048576");
    expect(recordingFileExtension("video/mp4;codecs=avc1.640033")).toBe("mp4");
    expect(recordingFileExtension("video/webm")).toBe("webm");
    expect(artifactSiteSlug("https://App.Example.COM/path")).toBe("app-example-com");
    expect(stillImagePaintProbeExpression(1000)).toContain("1000");
    expect(finalRecordingPaintExpression()).toContain("getAnimations()");
    expect(titleChangeScript("Initial")).toContain('"Initial"');
    expect(requestRecordingCaptureExpression("__trigger", "tab-1")).toContain('"tab-1"');
  });
});

describe("picked element, annotation, and window-open validation", () => {
  const validElement = {
    pageUrl: "https://example.com",
    pageTitle: "Example",
    selector: "#submit",
    tagName: "button",
    htmlPreview: "<button>Go</button>",
    styles: "color: black",
    componentName: "SubmitButton",
    source: {
      functionName: "SubmitButton",
      fileName: "src/App.tsx",
      lineNumber: 12,
      columnNumber: 4,
    },
    stack: [],
    pickedAt: "2026-01-01T00:00:00.000Z",
  };

  it("validates picked elements and annotation payloads strictly", () => {
    expect(isPickedElementPayload(validElement)).toBe(true);
    expect(isPickedElementPayload({ ...validElement, tagName: 42 })).toBe(false);
    expect(
      isPickedElementPayload({
        ...validElement,
        source: { ...validElement.source, lineNumber: Number.POSITIVE_INFINITY },
      }),
    ).toBe(false);
    expect(
      isPickedElementPayload({
        ...validElement,
        source: { ...validElement.source, columnNumber: Number.NaN },
      }),
    ).toBe(false);
    expect(
      isPreviewAnnotationPayload({
        id: "ann-1",
        pageUrl: "https://example.com",
        pageTitle: null,
        comment: "Fix spacing",
        createdAt: "2026-01-01T00:00:00.000Z",
        screenshot: null,
        elements: [
          { id: "el-1", element: validElement, rect: { x: 10, y: 20, width: 100, height: 40 } },
        ],
        regions: [{ id: "reg-1", rect: { x: 0, y: 0, width: 50, height: 50 } }],
        strokes: [
          {
            id: "str-1",
            color: "#2563eb",
            width: 3,
            points: [{ x: 1, y: 2 }],
            bounds: { x: 1, y: 2, width: 10, height: 10 },
          },
        ],
        styleChanges: [
          {
            targetId: "el-1",
            selector: "#submit",
            property: "color",
            previousValue: "black",
            value: "red",
          },
        ],
      }),
    ).toBe(true);
    expect(isPreviewAnnotationPayload({ id: "ann-1", screenshot: { width: 10 } })).toBe(false);
  });

  it("normalizes annotation rects, visibility, crops, and window open policies", () => {
    expect(normalizeCaptureRect({ x: 10, y: 20, width: 50, height: 30 })).toEqual({
      x: 10,
      y: 20,
      width: 50,
      height: 30,
    });
    expect(normalizeCaptureRect({ x: 10, y: 20, width: 0, height: 30 })).toBeNull();
    expect(
      hasVisibleAnnotationTargets(
        [{ x: 900, y: 0, width: 50, height: 50 }],
        { width: 800, height: 600 },
        1,
      ),
    ).toBe(false);
    expect(
      computeAnnotationCropBounds(
        { x: 10, y: 10, width: 100, height: 50 },
        { width: 800, height: 600 },
        2,
      ),
    ).toEqual({ x: 20, y: 20, width: 200, height: 100 });
    expect(
      previewWindowOpenAction({ url: "https://oauth.example.com", disposition: "new-window" }),
    ).toBe("popup");
    expect(
      previewWindowOpenAction({ url: "https://example.com", disposition: "foreground-tab" }),
    ).toBe("new-tab");
    expect(previewWindowOpenAction({ url: "about:blank", disposition: "new-window" })).toBe("deny");
    expect(
      previewWindowOpenAction({ url: "blob:https://example.com/1", disposition: "new-window" }),
    ).toBe("navigate");
  });
});

describe("keyboard, shortcut, and editing command normalization", () => {
  it("converts CDP keyboard params to Electron input events and maps editing commands", () => {
    expect(
      toKeyboardInputEvents({ type: "keyDown", key: "ArrowLeft", text: "", modifiers: 2 | 8 }),
    ).toEqual([{ type: "rawKeyDown", keyCode: "Left", modifiers: ["control", "shift"] }]);
    expect(toKeyboardInputEvents({ type: "char", text: "hi", modifiers: 0 })).toEqual([
      { type: "char", keyCode: "h", modifiers: [] },
      { type: "char", keyCode: "i", modifiers: [] },
    ]);
    expect(editingCommand("z", 4 | 8)).toEqual({ commands: ["redo"] });
    expect(editingCommand("c", 2)).toEqual({ commands: ["copy"] });
    expect(editingCommand("a", 2)).toBeNull();
  });

  it("identifies refresh/editing shortcuts and input signals", () => {
    expect(
      isPreviewRefreshShortcut(
        {
          type: "keyDown",
          key: "r",
          code: "KeyR",
          meta: true,
          control: false,
          shift: false,
          alt: false,
        },
        "darwin",
      ),
    ).toBe(true);
    expect(
      isPreviewEditingShortcut(
        {
          type: "keyDown",
          key: "◊",
          code: "KeyV",
          meta: true,
          control: false,
          shift: true,
          alt: true,
        },
        "darwin",
      ),
    ).toBe(true);
    expect(
      isPreviewEditingShortcut(
        {
          type: "keyDown",
          key: "y",
          code: "KeyY",
          meta: false,
          control: true,
          shift: false,
          alt: false,
        },
        "win32",
      ),
    ).toBe(true);
    expect(isPreviewInputSignal({ kind: "pointer", x: 10, y: 20, button: 0 })).toBe(true);
    expect(isPreviewInputSignal({ kind: "key", key: "a" })).toBe(false);
  });
});
