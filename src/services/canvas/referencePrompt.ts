import { videoReferenceParts, videoReferenceToken, type VideoReferenceBinding } from '@/services/ai/videoReferenceTokens'

export type AssetBinding = VideoReferenceBinding & { purpose: string; previousPurpose?: string }

// Only a change to the ordered inputs can seed a paragraph. The editable prompt
// owns its wording, including the user's choice to erase the entire paragraph.
export function syncPrompt(
  state: { promptReferenceIds?: string[] }, rows: AssetBinding[], video: boolean,
  read: () => string, write: (text: string) => void, ids = rows.map(row => row.id), matchBodyMentions = true
) {
  const previous = state.promptReferenceIds || []
  const sameInputs = ids.length === previous.length && ids.every((id, i) => id === previous[i])
  if (!ids.length && sameInputs) return false
  const original = read()
  const heading = '参考绑定:'
  let text = original.replace(/^[ \t]*(?:参考图分工[：:]|【资产绑定】|【参考绑定】|参考绑定：)[ \t]*$/gm, heading)
  const migrating = text !== original
  // Upgrade an exact, generated assignment in an existing binding paragraph. A user's
  // edited or deleted assignment and matching words elsewhere in the draft stay intact.
  for (const row of rows) {
    if (!row.previousPurpose || !text.includes(row.previousPurpose)) continue
    const token = videoReferenceToken(row.kind, row.id)
    const number = previous.length ? previous.indexOf(row.id) + 1 : row.number
    const lines = text.split('\n')
    const start = lines.findIndex(line => line.trim() === heading)
    if (start < 0) continue
    for (let i = start + 1; i < lines.length && lines[i].trim(); i++) {
      if (lines[i] === token + '：' + row.previousPurpose ||
          (number && lines[i] === '@' + number + '：' + row.previousPurpose)) {
        lines[i] = token + '：' + row.purpose
      }
    }
    text = lines.join('\n')
  }
  if (sameInputs && !migrating) {
    if (text === original) return false
    write(text)
    return true
  }
  if (previous.length) {
    const lines = text.split('\n').flatMap(line => {
      // A standalone assignment disappears with its input. Keep unrelated prose.
      const assigned = line.match(/^(@\d+|\[\[ref:(?:image|audio):[^\]\n]+\]\])：/)
      const oldId = assigned && (assigned[1][0] === '@'
        ? previous[Number(assigned[1].slice(1)) - 1] : videoReferenceParts(assigned[1])[0]?.id)
      if (oldId && !ids.includes(oldId)) return []
      if (video) {
        // Older single-frame drafts used @1. Keep its asset identity when the full strip is restored.
        if (migrating && assigned?.[1].startsWith('@') && oldId) {
          const row = rows.find(item => item.id === oldId)
          if (row) return [line.replace(assigned[1], videoReferenceToken(row.kind, row.id))]
        }
        return [line]
      }
      return [line.replace(/@(\d+)/g, (mention, n) => {
        const id = previous[Number(n) - 1]
        return !id ? mention : ids.includes(id) ? '@' + (ids.indexOf(id) + 1) : '（已移除参考图）'
      })]
    })
    text = lines.join('\n')
  }
  const lines = text.split('\n')
  const start = lines.findIndex(line => line.trim() === heading)
  let end = start + 1
  while (start >= 0 && end < lines.length && lines[end].trim() && !lines[end].startsWith('【')) end++
  const existing = start >= 0 ? lines.slice(start + 1, end).join('\n') : matchBodyMentions ? text : ''
  const additions = rows.filter((row, index) => {
    if (!migrating && previous.includes(ids[index])) return false
    const number = new RegExp('@' + row.number + '(?![0-9])')
    return !number.test(existing) && !existing.includes(videoReferenceToken(row.kind, row.id))
  }).map(row => (video ? videoReferenceToken(row.kind, row.id) : '@' + row.number) + '：' + row.purpose)
  if (additions.length) {
    if (start >= 0) {
      lines.splice(end, 0, ...additions)
      text = lines.join('\n')
    } else {
      text = [[heading, ...additions].join('\n'), text].filter(Boolean).join('\n\n')
    }
  } else {
    text = text.replace(/^参考绑定:[ \t]*\n(?:[ \t]*\n|$)/gm, '')
    if (text.trim() === heading) text = ''
  }
  state.promptReferenceIds = ids
  if (text !== original) write(text)
  return true
}

