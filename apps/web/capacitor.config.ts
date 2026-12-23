import type { CapacitorConfig } from "@capacitor/cli";

// The Android shell packages the R10 mobile build (pnpm build:mobile -> dist-mobile).
// No server.url: the WebView only loads the bundled assets.
const config: CapacitorConfig = {
  appId: "dev.exodusapp.mobile",
  appName: "Exodus",
  webDir: "dist-mobile",
  android: {
    path: "android",
    // Self-hosted servers on a LAN are often plain http://; the WebView page itself is https://localhost.
    allowMixedContent: true,
  },
  server: {
    androidScheme: "https",
    cleartext: true,
  },
};

export default config;
