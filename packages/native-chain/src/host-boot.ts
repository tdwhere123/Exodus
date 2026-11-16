import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as LlmRetry from '@deepseek-ai/dsh-llm-retry'
import AgentDefaultModel from '@deepseek-ai/dsh-agent-default-model'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-api-gateway'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { apply as applyJsonl, type Config as JsonlConfig } from '@deepseek-ai/dsh-session-persistence-jsonl'
import SqliteSessionQueryEngine from '@deepseek-ai/dsh-session-query-sqlite'
import Storage from '@deepseek-ai/dsh-storage'
import { apply as applyStorageDomain } from '@deepseek-ai/dsh-storage-domain'
import { apply as applyJsonStorage, type Config as JsonStorageConfig } from '@deepseek-ai/dsh-storage-json'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import { apply as applyFakeLlm, FAKE_MODEL, FAKE_PROVIDER, FakeLlmAdapter } from './fake-llm.ts'
import { mountHostPlugin, type HostPluginHandle } from './host-plugin.ts'
import * as TranscriptProjection from './transcript-projection.ts'

export type HostChain = {
  readonly ctx: Context
  readonly adapter: FakeLlmAdapter
  host: HostPluginHandle
  dispose(): Promise<void>
}

function dataDirs(home: string): { sessions: string, storage: string, query: string } {
  const sessions = join(home, 'sessions')
  const storage = join(home, 'storage')
  mkdirSync(sessions, { recursive: true })
  mkdirSync(storage, { recursive: true })
  return { sessions, storage, query: join(home, 'session-query.sqlite') }
}

export async function bootHost(home: string): Promise<HostChain> {
  const dirs = dataDirs(home)
  const ctx = new Context()
  const adapter = new FakeLlmAdapter()
  await ctx.plugin(Loader, { baseUrl: import.meta.url })
  await ctx.loader.create({ name: '@deepseek-ai/dsh-typert-registry' })
  await ctx.loader.create({ name: '@deepseek-ai/dsh-typert-loader', config: {
    packages: ['@deepseek-ai/dsh-commands', '@deepseek-ai/dsh-llm'],
  } })
  await ctx.loader.create({ name: '@deepseek-ai/dsh-api-remote-access' })
  await ctx.plugin(LocalCredentialProvider)
  await ctx.loader.create({ name: '@deepseek-ai/dsh-client-connection', config: {} })
  await ctx.plugin(LocalFileSystem)
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  applyFakeLlm(ctx, adapter)
  await ctx.plugin(AgentDefaultModel, { provider: FAKE_PROVIDER, model: FAKE_MODEL })
  await ctx.plugin(LocalAttachmentStore, { dshHome: home })
  await ctx.plugin(CommandRuntime)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(LlmRetry)
  await applyJsonl(ctx, { root: dirs.sessions, compression: 'none' } as JsonlConfig)
  await ctx.plugin(Storage)
  await ctx.plugin({
    name: 'storage-json',
    inject: ['storage'],
    apply: (pluginCtx: Context) => applyJsonStorage(pluginCtx, { root: dirs.storage } as JsonStorageConfig),
  })
  await ctx.plugin({
    name: 'storage-domain',
    inject: ['storage'],
    apply: (pluginCtx: Context) => applyStorageDomain(pluginCtx, { backend: 'json' }),
  })
  await ctx.plugin(WorkspaceRegistry)
  await ctx.plugin(SqliteSessionQueryEngine, { path: dirs.query, openAt: 'never' })
  await ctx.plugin(TranscriptProjection)
  await ctx.loader.create({ name: '@deepseek-ai/dsh-api-gateway', config: {} })
  await ctx.loader.create({ name: '@deepseek-ai/dsh-client-file-upload' })
  await ctx.loader.create({ name: '@deepseek-ai/dsh-api-session-controller', config: { nativeOpen: false } })
  await ctx.loader.await()
  if (ctx.get('sessionController') === undefined) {
    throw new Error(`native Session Controller did not activate: ${[...ctx.loader.entries()].map(entry => `${entry.options.name}:${entry.fiber?.state}`).join(', ')}`)
  }
  const host = await mountHostPlugin(ctx)
  return {
    ctx,
    adapter,
    host,
    async dispose() {
      await ctx.fiber.dispose()
    },
  }
}
