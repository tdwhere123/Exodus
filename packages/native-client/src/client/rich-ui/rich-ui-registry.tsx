import type { ReactNode } from 'react'
import {
  RICH_UI_ACTION_SCHEMA_VERSION,
  type RichUiComponentType,
  type RichUiItemView,
  type RichUiView,
} from '@exodus/protocol'
import { isRichUiComponentSupported, RICH_UI_SUPPORTED_VERSIONS } from './rich-ui-anchors.ts'
import { RichUiCardFrame } from './rich-ui-card-frame.tsx'
import { RichUiChartView } from './rich-ui-chart.tsx'
import {
  RichUiCompareView,
  RichUiDocumentPreviewView,
  RichUiExcerptView,
  RichUiMetricView,
  RichUiTableView,
} from './rich-ui-data-views.tsx'
import {
  RichUiChecklistView,
  RichUiChoiceView,
  RichUiFormView,
  RichUiRangeView,
  RichUiTabsView,
} from './rich-ui-inputs.tsx'

export type RichUiComponentProps = {
  readonly view: RichUiView
  readonly item: RichUiItemView
  readonly actionSchemaSupported: boolean
  readonly siblingItems: ReadonlyMap<string, RichUiItemView>
  readonly renderSibling: (child: RichUiItemView) => ReactNode
}

type RegistryEntry = {
  readonly supportedVersions: ReadonlySet<number>
  readonly render: (props: RichUiComponentProps) => ReactNode
}

export const RICH_UI_REGISTRY: Readonly<Record<RichUiComponentType, RegistryEntry>> = {
  table: {
    supportedVersions: RICH_UI_SUPPORTED_VERSIONS.table,
    render: p => <RichUiTableView view={p.view} item={p.item} actionSchemaSupported={p.actionSchemaSupported} />,
  },
  chart: {
    supportedVersions: RICH_UI_SUPPORTED_VERSIONS.chart,
    render: p => <RichUiChartView view={p.view} item={p.item} actionSchemaSupported={p.actionSchemaSupported} />,
  },
  metric: {
    supportedVersions: RICH_UI_SUPPORTED_VERSIONS.metric,
    render: p => <RichUiMetricView view={p.view} item={p.item} />,
  },
  compare: {
    supportedVersions: RICH_UI_SUPPORTED_VERSIONS.compare,
    render: p => <RichUiCompareView view={p.view} item={p.item} actionSchemaSupported={p.actionSchemaSupported} />,
  },
  excerpt: {
    supportedVersions: RICH_UI_SUPPORTED_VERSIONS.excerpt,
    render: p => <RichUiExcerptView view={p.view} item={p.item} />,
  },
  document_preview: {
    supportedVersions: RICH_UI_SUPPORTED_VERSIONS.document_preview,
    render: p => <RichUiDocumentPreviewView view={p.view} item={p.item} />,
  },
  choice: {
    supportedVersions: RICH_UI_SUPPORTED_VERSIONS.choice,
    render: p => <RichUiChoiceView view={p.view} item={p.item} actionSchemaSupported={p.actionSchemaSupported} />,
  },
  checklist: {
    supportedVersions: RICH_UI_SUPPORTED_VERSIONS.checklist,
    render: p => <RichUiChecklistView view={p.view} item={p.item} actionSchemaSupported={p.actionSchemaSupported} />,
  },
  range: {
    supportedVersions: RICH_UI_SUPPORTED_VERSIONS.range,
    render: p => <RichUiRangeView view={p.view} item={p.item} actionSchemaSupported={p.actionSchemaSupported} />,
  },
  form: {
    supportedVersions: RICH_UI_SUPPORTED_VERSIONS.form,
    render: p => <RichUiFormView view={p.view} item={p.item} actionSchemaSupported={p.actionSchemaSupported} />,
  },
  tabs: {
    supportedVersions: RICH_UI_SUPPORTED_VERSIONS.tabs,
    render: p => (
      <RichUiTabsView
        view={p.view}
        item={p.item}
        siblingItems={p.siblingItems}
        renderSibling={p.renderSibling}
      />
    ),
  },
}

export { isRichUiComponentSupported }
export {
  applyA2uiMessage,
  applyA2uiMessages,
  createA2uiCatalogStore,
  mapA2uiComponentToRichUiItem,
  resolveA2uiSurfaceItems,
  sanitizeA2uiText,
  type A2uiCatalogStore,
  type A2uiComponentDescriptor,
  type A2uiSurfaceMessage,
  type A2uiSurfaceState,
} from './a2ui-catalog-adapter.ts'

export function RichUiItemRenderer({
  view,
  item,
  siblingItems,
}: {
  readonly view: RichUiView
  readonly item: RichUiItemView
  readonly siblingItems: ReadonlyMap<string, RichUiItemView>
}) {
  // Degraded items never invoke dataset RPCs or submit hooks.
  if (item.status === 'degraded') {
    return <RichUiCardFrame view={view} item={item} degradedReason={item.degradedReason ?? 'invalid_params'} />
  }

  const entry = (RICH_UI_REGISTRY as Readonly<Record<string, RegistryEntry | undefined>>)[item.type]
  if (entry === undefined) {
    return <RichUiCardFrame view={view} item={item} degradedReason="unknown_component" />
  }
  if (!entry.supportedVersions.has(item.componentVersion)) {
    return <RichUiCardFrame view={view} item={item} degradedReason="version_unsupported" />
  }

  const actionSchemaSupported = view.actionSchemaVersion === RICH_UI_ACTION_SCHEMA_VERSION
  const renderSibling = (child: RichUiItemView): ReactNode => (
    <RichUiItemRenderer view={view} item={child} siblingItems={siblingItems} />
  )

  return (
    <>
      {entry.render({
        view,
        item,
        actionSchemaSupported,
        siblingItems,
        renderSibling,
      })}
    </>
  )
}
