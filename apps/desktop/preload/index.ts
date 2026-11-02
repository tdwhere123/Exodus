import { contextBridge } from "electron";

/**
 * Minimal preload — expose no privileged filesystem/DB/secret APIs.
 * Do not expose: keytar, fs, credentials, local-auth token, provider apiKey.
 */
contextBridge.exposeInMainWorld("exodusDesktop", {
  version: "0.0.0",
});
