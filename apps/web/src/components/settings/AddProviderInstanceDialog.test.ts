import { describe, expect, it } from "vite-plus/test";

import {
  getProviderIdentityDraft,
  resolveWizardNavigation,
  updateProviderIdentityDraft,
} from "./AddProviderInstanceDialog.logic";

describe("resolveWizardNavigation", () => {
  const invalidId = { instanceIdError: "Instance ID is required." };

  // regression: #2813 the wizard advanced past an invalid instance id
  it("blocks Next from Identity to Config while the instance id is invalid", () => {
    expect(resolveWizardNavigation(1, 2, 3, invalidId)).toEqual({
      kind: "blocked",
      step: 1,
      error: "Instance ID is required.",
    });
  });

  it("stops a direct Driver-to-Config skip at Identity and surfaces its error", () => {
    expect(resolveWizardNavigation(0, 2, 3, invalidId)).toEqual({
      kind: "blocked",
      step: 1,
      error: "Instance ID is required.",
    });
  });
});

describe("provider identity drafts", () => {
  it("keeps identity drafts per driver", () => {
    const drafts = updateProviderIdentityDraft({}, "pi", {
      label: "Work",
      instanceIdOverride: "pi_work",
    });

    expect(getProviderIdentityDraft(drafts, "pi")).toMatchObject({
      label: "Work",
      instanceIdOverride: "pi_work",
    });
    expect(getProviderIdentityDraft(drafts, "other")).toEqual({
      label: "",
      accentColor: "",
      instanceIdOverride: null,
    });
  });
});
