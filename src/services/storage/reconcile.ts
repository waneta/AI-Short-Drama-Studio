/** Apply a JSON snapshot while retaining unchanged reactive nodes and editor state. */
export function reconcileSnapshot<T>(current: T, next: T): T {
  if (current === next) return current
  if (Array.isArray(current) && Array.isArray(next)) {
    // Reordering/replacing entities is a real graph change; do not mutate one ID into another.
    if (current.length !== next.length || current.some((value, index) => value && next[index] && typeof value === 'object' && typeof next[index] === 'object' && value.id !== next[index].id)) return next
    for (let index = 0; index < next.length; index++) {
      const value = reconcileSnapshot(current[index], next[index])
      if (value !== current[index]) current[index] = value
    }
    return current
  }
  if (current && next && typeof current === 'object' && typeof next === 'object' && !Array.isArray(current) && !Array.isArray(next)) {
    const target = current as Record<string, unknown>, source = next as Record<string, unknown>
    for (const key of Object.keys(target)) if (!Object.hasOwn(source, key)) delete target[key]
    for (const key of Object.keys(source)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) continue
      const value = reconcileSnapshot(target[key], source[key])
      if (value !== target[key]) target[key] = value
    }
    return current
  }
  return next
}
