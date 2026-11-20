export interface PreviewResource {
  readonly executionTarget: string
  readonly workspace: string
  readonly resourceId: string
  readonly viewKind: string
  readonly version: string
  readonly origin: 'composer' | 'branch'
}

export function previewResourceKey(resource: PreviewResource): string {
  return [resource.executionTarget, resource.workspace, resource.resourceId, resource.viewKind, resource.version]
    .map(part => part.replaceAll('%', '%25').replaceAll('|', '%7C')).join('|')
}

export interface PreviewTabs {
  readonly resources: ReadonlyMap<string, PreviewResource>
  readonly activeKey: string | null
}

export type PreviewRegistry = ReadonlyMap<string, PreviewTabs>

export const emptyPreviewTabs: PreviewTabs = { resources: new Map(), activeKey: null }

export function openPreview(tabs: PreviewTabs, resource: PreviewResource): PreviewTabs {
  const key = previewResourceKey(resource)
  if (tabs.resources.has(key)) return { ...tabs, activeKey: key }
  return { resources: new Map(tabs.resources).set(key, resource), activeKey: key }
}

export function closePreview(tabs: PreviewTabs, key: string): PreviewTabs {
  const resources = new Map(tabs.resources)
  resources.delete(key)
  return {
    resources,
    activeKey: tabs.activeKey === key ? [...resources.keys()].at(-1) ?? null : tabs.activeKey,
  }
}
