import type { BotId } from './ids.ts'
import { nonEmptyString, nonNegInt, nullable, oneOf, shape, textString, typedParser } from './validation.ts'

export type CharterDocumentView = {
  readonly scope: 'shared' | 'bot'
  readonly botId: BotId | null
  readonly content: string
  readonly updatedAt: number | null
  readonly version: number
}

export const parseCharterDocumentView = typedParser<CharterDocumentView>(shape({
  scope: oneOf(['shared', 'bot'], 'charter scope'),
  botId: nullable(nonEmptyString),
  content: textString,
  updatedAt: nullable(nonNegInt),
  version: nonNegInt,
}), document => {
  if ((document.scope === 'bot') !== (document.botId !== null)) {
    throw new Error('charter scope must match its botId')
  }
})
