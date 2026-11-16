import type { Context, Fiber } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'

export const HOST_PLUGIN_NAME = 'exodus-native-host'

export type HostPluginHandle = {
  readonly events: SessionEvent[]
  readonly fiber: Fiber
}

function applyHost(ctx: Context, events: SessionEvent[]): void {
  ctx.on('session/event', (_session: Session, event: SessionEvent) => {
    events.push(event)
  })
}

export async function mountHostPlugin(ctx: Context): Promise<HostPluginHandle> {
  const events: SessionEvent[] = []
  const fiber = ctx.plugin({
    name: HOST_PLUGIN_NAME,
    inject: ['sessions'],
    apply: (pluginCtx: Context) => applyHost(pluginCtx, events),
  })
  await fiber
  return { events, fiber }
}
