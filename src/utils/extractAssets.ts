import { isFieldLabelName, keepRecurringProps, propsListedInPlay } from './scriptMarkdown'

type AssetRow = Record<string, unknown>
const nameKey = (name: unknown) => String(name || '').replace(/\s+/g, '').toLowerCase()
const rows = (value: unknown): AssetRow[] => Array.isArray(value)
  ? value.filter((row): row is AssetRow => Boolean(row) && typeof row === 'object' && !Array.isArray(row))
  : []

/** Validate both lists together so malformed output is repaired before any stage is saved. */
export function hasExtractedAssetLists(raw: any): boolean {
  return Array.isArray(raw?.subjects) && Array.isArray(raw?.props) &&
    raw.subjects.every((row: any) => row && typeof row.name === 'string' && row.name.trim() &&
      ['person', 'animal', 'other'].includes(row.kind)) &&
    raw.props.every((row: any) => row && typeof row.name === 'string' && row.name.trim())
}

/** Route objects before prop deduplication; `other` alone never makes an object a character. */
export function partitionExtractedAssets(raw: unknown, play: string) {
  const data = raw as { subjects?: unknown; props?: unknown } | null
  const subjects: AssetRow[] = []
  const moved: AssetRow[] = []
  const seen = new Set<string>()
  for (const row of rows(data?.subjects)) {
    const name = String(row.name || '').trim()
    const key = nameKey(name)
    if (!key || isFieldLabelName(name)) continue
    const evidence = typeof row.characterEvidence === 'string' ? row.characterEvidence.trim() : ''
    // Independent nonhuman agents (e.g. a speaking robot) need evidence from this script.
    const otherCharacter = row.kind === 'other' && row.entityType === 'character' &&
      evidence.length >= 2 && play.includes(evidence)
    if (row.entityType === 'prop' || (row.kind !== 'person' && row.kind !== 'animal' && !otherCharacter)) {
      moved.push({ ...row, name })
      continue
    }
    if (seen.has(key)) continue
    seen.add(key)
    subjects.push({ ...row, name })
  }
  const props = keepRecurringProps(
    play,
    [...moved, ...rows(data?.props), ...propsListedInPlay(play)].map(row => ({
      name: String(row.name || '').trim(), description: String(row.description || '').trim()
    })),
    subjects.map(row => String(row.name))
  ).map((row, index) => ({ id: `prop_${index + 1}`, ...row }))
  return { subjects, props, movedToProps: moved.map(row => String(row.name)) }
}
