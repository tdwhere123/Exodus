import { definePlugin } from "@oxlint/plugins";

import noUnreasonedStateSync from "./rules/no-unreasoned-state-sync.ts";

export default definePlugin({
  meta: { name: "t3code" },
  rules: { "no-unreasoned-state-sync": noUnreasonedStateSync },
});
