export const DATA_SOURCES = ['live', 'mock_unwired'] as const
export type DataSource = (typeof DATA_SOURCES)[number]

export function parseDataSource(value: unknown): DataSource {
  if (value === 'live' || value === 'mock_unwired') return value
  throw new Error('dataSource must be live or mock_unwired')
}
