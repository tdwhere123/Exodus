import { describe, expect, it } from "vite-plus/test";

import { clerkAppearance } from "~/components/clerk/clerkAppearance";

describe("clerkAppearance", () => {
  it("targets the clerk CSS layer and maps variables to semantic CSS tokens", () => {
    expect(clerkAppearance.cssLayerName).toBe("clerk");
    expect(clerkAppearance.options).toEqual({ shimmer: false });
    expect(clerkAppearance.variables).toMatchObject({
      borderRadius: "0.5rem",
      colorPrimary: "var(--update-foreground)",
      colorPrimaryForeground: "var(--card)",
      colorDanger: "var(--error)",
      colorSuccess: "var(--success)",
      colorWarning: "var(--warning)",
      colorNeutral: "var(--contrast-foreground)",
      colorForeground: "var(--contrast-foreground)",
      colorMuted: "color-mix(in srgb, var(--card) 98%, var(--contrast-foreground))",
      colorMutedForeground: "var(--contrast-muted-foreground)",
      colorBackground: "var(--card)",
      colorInputForeground: "var(--contrast-foreground)",
      colorInput: "var(--secondary)",
      colorRing: "var(--ring)",
    });
  });

  it("applies glass modal surfaces and semantic feedback text tokens", () => {
    expect(clerkAppearance.elements.modalBackdrop).toContain("dialog-backdrop");
    expect(clerkAppearance.elements.cardBox).toContain("dialog-glass");
    expect(clerkAppearance.elements.formFieldErrorText).toEqual({
      color: "var(--error-foreground)",
    });
    expect(clerkAppearance.elements.formFieldWarningText).toEqual({
      color: "var(--warning-foreground)",
    });
    expect(clerkAppearance.elements.formFieldSuccessText).toEqual({
      color: "var(--success-foreground)",
    });
    expect(clerkAppearance.signIn.elements.formButtonPrimary).toContain("bg-primary");
    expect(clerkAppearance.signUp.elements.formButtonPrimary).toContain("bg-primary");
  });
});
