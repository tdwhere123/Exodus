import {
  RICH_UI_LIMITS, parseBindingContextUsage, parseQuoteRef, parseRichUiActionReceipt,
  parseRichUiDatasetPage, parseRichUiScopeRef, parseRichUiStateDelta, parseRichUiView,
} from './rich-ui.ts'
import { list, nonEmptyString, nonNegInt, nullable, oneOf, posInt, shape, type Check } from './validation.ts'

export const quoteRefsCheck: Check = value => {
  if (!Array.isArray(value) || value.length > RICH_UI_LIMITS.maxQuoteRefs) throw new Error('invalid quote list length')
  for (const quote of value) parseQuoteRef(quote)
}

export const richUiRequestSchemas = {
  richUiViews: shape({ scope: parseRichUiScopeRef }, { afterCreatedAt: nonNegInt }),
  richUiDataset: shape({
    viewId: nonEmptyString, itemId: nonEmptyString, offset: nonNegInt, limit: posInt,
    expectedSourceVersion: nonEmptyString,
  }),
  richUiSubmit: shape({
    actionId: nonEmptyString, viewId: nonEmptyString, itemId: nonEmptyString,
    kind: oneOf(['submit', 'continue'], 'rich UI action kind'), stateDelta: parseRichUiStateDelta,
    sourceVersion: nullable(nonEmptyString), actionSchemaVersion: posInt,
  }),
  richUiReconcile: shape({ actionId: nonEmptyString }),
  bindingContextUsage: shape({ bindingId: nonEmptyString }),
}

export const richUiResultParsers = {
  richUiViews: list(parseRichUiView),
  richUiDataset: parseRichUiDatasetPage,
  richUiSubmit: parseRichUiActionReceipt,
  richUiReconcile: parseRichUiActionReceipt,
  bindingContextUsage: parseBindingContextUsage,
}
