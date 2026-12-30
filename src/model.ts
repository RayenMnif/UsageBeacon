/** The name used for grouping: the same model reported by two agents should be one row. */
export function modelName(raw: string): string {
  let m = raw.trim().toLowerCase().split('/').at(-1)!.replace(/\[\w+\]$/, '').replace(/[-@]20\d{2}-?\d{2}-?\d{2}(?=$|:)/, '').replace(/-v\d+:\d+$/, '')
  m = m.replace(/^(?:[a-z]{2,6}\.)?anthropic\./, '')
  return m.startsWith('claude') ? m.replaceAll('.', '-') : m
}
