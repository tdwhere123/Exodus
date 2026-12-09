import {
  SERVICE_LAUNCHER_CONTEXT_ENV,
  SERVICE_UNIT_ENV,
} from "../../../src/host/connection/service/launcher/serviceProtocol.ts";

// Agents inside a managed Exodus service inherit its home and launcher context; CI has neither.
for (const name of ["EXODUS_HOME", SERVICE_UNIT_ENV, SERVICE_LAUNCHER_CONTEXT_ENV]) {
  delete process.env[name];
}
