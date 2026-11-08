import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./cache/queryClient";
import { applyTheme } from "./lib/theme";
import {
  resetRuntimeClientToMock,
  setRuntimeClient,
  tryCreateInjectedHttpClient,
} from "./cache/runtimeClient";
import { App } from "./App";
import "./styles/base.css";

applyTheme("light");

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Missing #root");
}

async function boot(): Promise<void> {
  // Injected {baseUrl, getToken} or Electron bridge → HTTP; else keep mock (banner stays).
  try {
    const http = await tryCreateInjectedHttpClient();
    if (http) {
      setRuntimeClient(http);
    } else {
      resetRuntimeClientToMock();
    }
  } catch {
    resetRuntimeClientToMock();
  }

  createRoot(rootEl!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void boot();
