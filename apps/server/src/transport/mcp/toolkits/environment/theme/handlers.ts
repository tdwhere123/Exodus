import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import { THEME_GUIDE } from "@exodus/shared/themeCss";
import { MOBILE_THEME_IDS } from "@exodus/shared/themePalettes";
import * as Effect from "effect/Effect";
import * as Struct from "effect/Struct";
import * as EnvironmentTheme from "../../../../../host/settings/environmentTheme.ts";
import * as ThreadCommandExecutor from "../../../../../execution/engine/commit/ThreadCommandExecutor.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";
import { unavailable } from "../../../access/threadAccess.ts";
import { ThemeToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ThemeToolkit, {
  exodus_theme_read: McpToolAccess.reads(({ themeId }) =>
    Effect.gen(function* () {
      const themes = yield* EnvironmentTheme.EnvironmentThemeService;
      const {
        current,
        themesDir,
        themes: published,
        theme,
      } = yield* themes.read(themeId).pipe(
        Effect.catchTags({
          EnvironmentThemeRefusedError: (error) =>
            Effect.fail(
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
            ),
          ServerSettingsError: () => Effect.fail(unavailable()),
        }),
      );
      return {
        current,
        builtIn: MOBILE_THEME_IDS,
        published: published.map(({ id, name, css, background }) => ({
          id,
          name,
          hasCss: Boolean(css),
          hasBackground: background !== undefined,
        })),
        ...(theme === undefined ? {} : { theme: Struct.omit(theme, ["id", "background"]) }),
        themesDir,
        guide: THEME_GUIDE,
      };
    }),
  ),
  exodus_theme_set: McpToolAccess.writesEnvironment(({ themeId, theme, appearance }, check) =>
    Effect.gen(function* () {
      const input =
        themeId !== undefined
          ? { themeId, theme, appearance }
          : theme === undefined && appearance !== undefined
            ? { appearance }
            : undefined;
      if (input === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Give `themeId`, `appearance`, or both. `theme` needs a `themeId`.",
        });
      }
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const themes = yield* EnvironmentTheme.EnvironmentThemeService;
      const set = Effect.gen(function* () {
        // The turn may have ended, or the thread's modes changed, while this waited for the lock.
        yield* check;
        yield* themes.apply(input).pipe(
          Effect.catchTags({
            EnvironmentThemeRefusedError: (error) =>
              Effect.fail(
                new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
              ),
            EnvironmentThemeNotSelectedError: () => Effect.fail(unavailable()),
          }),
        );
        return {
          ...(themeId === undefined ? {} : { themeId }),
          ...(appearance === undefined ? {} : { appearance }),
          published: theme !== undefined,
        };
      });
      return yield* scope.thread === undefined
        ? set
        : executor.withLock(scope.thread.threadId, set);
    }),
  ),
});
