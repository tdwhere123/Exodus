import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import {
  INITIAL_SPECIMEN_MODELS,
  resolveEffectiveEffort,
  resolveModelBySlug,
} from "~/gallery/specimen/composer/modelCatalog";
import {
  applyMagneticDetent,
  isOffEffortStop,
  ReasoningEffortSlider,
  type ReasoningEffortStop,
  resolveEffortDepthMetrics,
} from "~/ui/motion/ReasoningEffortSlider";

const TWO_STOPS: readonly ReasoningEffortStop[] = [
  { id: "low", label: "Standard", shortLabel: "Std" },
  { id: "high", label: "Deep", shortLabel: "Deep" },
];

const THREE_STOPS: readonly ReasoningEffortStop[] = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium", shortLabel: "Med" },
  { id: "high", label: "High" },
];

const FOUR_STOPS: readonly ReasoningEffortStop[] = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium", shortLabel: "Med" },
  { id: "high", label: "High" },
  { id: "max", label: "Max" },
];

const FIVE_STOPS_WITH_OFF: readonly ReasoningEffortStop[] = [
  { id: "off", label: "Off" },
  ...FOUR_STOPS,
];

describe("ReasoningEffortSlider", () => {
  it("renders nothing when levels is empty and omits slider track for a single stop", () => {
    expect(
      renderToStaticMarkup(
        <ReasoningEffortSlider
          levels={[]}
          value={null}
          onValueChange={() => {}}
          title="Effort"
          ariaLabel="Effort"
        />,
      ),
    ).toBe("");

    const singleHtml = renderToStaticMarkup(
      <ReasoningEffortSlider
        levels={[{ id: "medium", label: "Medium" }]}
        value="medium"
        onValueChange={() => {}}
        title="Effort"
        ariaLabel="Effort"
      />,
    );
    expect(singleHtml).toContain('data-slot="effort-slider-tray"');
    expect(singleHtml).not.toContain('role="slider"');
    expect(singleHtml).toContain('data-layout="grid"');
  });

  it("renders 2, 3, 4, and 5-stop configurations with exact ARIA bounds and axis alignment", () => {
    const twoHtml = renderToStaticMarkup(
      <ReasoningEffortSlider
        levels={TWO_STOPS}
        value="low"
        onValueChange={() => {}}
        title="Thinking effort"
        ariaLabel="Thinking effort"
        sliderTestId="effort-slider"
      />,
    );
    expect(twoHtml).toContain('aria-valuemax="1"');
    expect(twoHtml).toContain('aria-valuenow="0"');
    expect(twoHtml).toContain('aria-valuetext="Standard"');
    expect(twoHtml).toContain(">Std</button>");
    expect(twoHtml).toContain(">Deep</button>");
    expect(twoHtml).toContain('data-layout="axis"');
    expect(twoHtml.match(/data-slot="effort-slider-pip"/g)).toHaveLength(2);

    const threeHtml = renderToStaticMarkup(
      <ReasoningEffortSlider
        levels={THREE_STOPS}
        value="medium"
        onValueChange={() => {}}
        title="Thinking effort"
        ariaLabel="Thinking effort"
      />,
    );
    expect(threeHtml).toContain('aria-valuemax="2"');
    expect(threeHtml).toContain('aria-valuenow="1"');
    expect(threeHtml).toContain('aria-valuetext="Medium"');
    expect(threeHtml).toContain("calc(14px + (100% - 28px) * 0.5)");
    expect(threeHtml.match(/data-slot="effort-slider-pip"/g)).toHaveLength(3);

    const fourMaxHtml = renderToStaticMarkup(
      <ReasoningEffortSlider
        levels={FOUR_STOPS}
        value="max"
        onValueChange={() => {}}
        title="Thinking effort"
        ariaLabel="Thinking effort"
        stopRole="menuitemradio"
        stopTestId={(id) => `stop-${id}`}
      />,
    );
    expect(fourMaxHtml).toContain('aria-valuemax="3"');
    expect(fourMaxHtml).toContain('aria-valuenow="3"');
    expect(fourMaxHtml).toContain('aria-valuetext="Max"');
    expect(fourMaxHtml).toContain('role="menuitemradio"');
    expect(fourMaxHtml).toContain('aria-checked="true"');
    expect(fourMaxHtml).toContain('data-testid="stop-max"');

    const fiveOffHtml = renderToStaticMarkup(
      <ReasoningEffortSlider
        levels={FIVE_STOPS_WITH_OFF}
        value="off"
        onValueChange={() => {}}
        title="Thinking effort"
        ariaLabel="Thinking effort"
      />,
    );
    expect(fiveOffHtml).toContain('aria-valuemax="4"');
    expect(fiveOffHtml).toContain('aria-valuenow="0"');
    expect(fiveOffHtml).toContain('aria-valuetext="Off"');
    expect(fiveOffHtml).toContain('data-slot="effort-slider-value" data-off="true"');
    expect(fiveOffHtml).toContain('data-slot="effort-slider-fill" data-off="true"');
    expect(fiveOffHtml).toContain('data-slot="effort-slider-thumb" data-off="true"');
    expect(fiveOffHtml.match(/data-slot="effort-slider-pip"/g)).toHaveLength(5);
  });

  it("falls back to an equal grid when stop count exceeds 5 or labels are long", () => {
    const longLabelsHtml = renderToStaticMarkup(
      <ReasoningEffortSlider
        levels={[
          { id: "low", label: "Conversational" },
          { id: "high", label: "Extended Research" },
        ]}
        value="low"
        onValueChange={() => {}}
        title="Effort"
        ariaLabel="Effort"
      />,
    );
    expect(longLabelsHtml).toContain('data-layout="grid"');
  });

  it("computes monotonic magnetic detents, pure thumb surface, and pip occlusion behind fill", () => {
    expect(isOffEffortStop("off")).toBe(true);
    expect(isOffEffortStop("NONE")).toBe(true);
    expect(isOffEffortStop("low")).toBe(false);

    expect(applyMagneticDetent(0, 4)).toBe(0);
    expect(applyMagneticDetent(1, 4)).toBe(1);
    expect(applyMagneticDetent(1 / 3, 4)).toBeCloseTo(1 / 3, 6);
    for (let step = 1; step <= 20; step += 1) {
      const prev = applyMagneticDetent((step - 1) / 20, 5);
      const curr = applyMagneticDetent(step / 20, 5);
      expect(curr).toBeGreaterThan(prev);
    }

    expect(FOUR_STOPS.map((_, i) => resolveEffortDepthMetrics(FOUR_STOPS, i).depthRatio)).toEqual([
      0,
      1 / 3,
      2 / 3,
      1,
    ]);
    expect(resolveEffortDepthMetrics(FIVE_STOPS_WITH_OFF, 0)).toEqual({
      isOff: true,
      depthRatio: 0,
    });
    expect(resolveEffortDepthMetrics(FIVE_STOPS_WITH_OFF, 4)).toEqual({
      isOff: false,
      depthRatio: 1,
    });

    const fiveHighHtml = renderToStaticMarkup(
      <ReasoningEffortSlider
        levels={FIVE_STOPS_WITH_OFF}
        value="high"
        onValueChange={() => {}}
        title="Thinking effort"
        ariaLabel="Thinking effort"
      />,
    );
    expect(fiveHighHtml).not.toContain("<svg");
    expect(fiveHighHtml.match(/data-covered="true"/g)).toHaveLength(4);
  });

  it("resolves closest or default valid stop across heterogeneous catalog models", () => {
    const opus = resolveModelBySlug(INITIAL_SPECIMEN_MODELS, "anthropic/claude-opus-5-5");
    const astra = resolveModelBySlug(INITIAL_SPECIMEN_MODELS, "openai/gpt-6.2-astra");
    const neon = resolveModelBySlug(INITIAL_SPECIMEN_MODELS, "google/gemini-4-neon");
    const hydrogen = resolveModelBySlug(INITIAL_SPECIMEN_MODELS, "google/gemini-4-hydrogen");
    const haiku = resolveModelBySlug(INITIAL_SPECIMEN_MODELS, "anthropic/claude-haiku-5-5");

    expect(opus.effortLevels).toHaveLength(4);
    expect(astra.effortLevels).toHaveLength(5);
    expect(neon.effortLevels).toHaveLength(3);
    expect(hydrogen.effortLevels).toHaveLength(2);
    expect(haiku.effortLevels).toHaveLength(0);

    expect(resolveEffectiveEffort(neon, "max")?.id).toBe("high");
    expect(resolveEffectiveEffort(hydrogen, "max")?.id).toBe("high");
    expect(resolveEffectiveEffort(hydrogen, "medium")?.id).toBe("low");
    expect(resolveEffectiveEffort(opus, "off")?.id).toBe("low");
    expect(resolveEffectiveEffort(haiku, "high")).toBeNull();
  });
});
