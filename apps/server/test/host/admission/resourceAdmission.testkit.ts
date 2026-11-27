import * as SubscriptionRef from "effect/SubscriptionRef";

import type { PhysicalResourceAdmission } from "../../../src/host/admission/resourceAdmission.ts";

export const makeEmptyAdmissionSnapshot = () =>
  SubscriptionRef.make<
    PhysicalResourceAdmission["Service"]["snapshot"]["value"]
  >({
    epoch: "test-admission",
    revision: 0,
    operations: [],
    notices: [],
    reservedBytes: 0,
    availableBytes: null,
  });
