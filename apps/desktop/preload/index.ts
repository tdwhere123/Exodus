import { contextBridge } from "electron";

/** Minimal preload — expose no privileged filesystem/DB/secret APIs. */
contextBridge.exposeInMainWorld("exodusDesktop", {
  version: "0.0.0",
});
