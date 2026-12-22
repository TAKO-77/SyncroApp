import type { AppData, Task, WorkspaceNote } from '../../types'

// Rules for the workspaces shared between accounts inside the local document. Their tasks and notes
// are in the same lists as the private ones; `TaskWorkspace.shared` tells them apart.

export const sharedIds = (d: Pick<AppData, 'workspaces'>) => new Set(d.workspaces.filter(w => w.shared).map(w => w.id))

/** The document with only the private content (`shared: false`) or only the shared content of the three lists. */
function pick(d: AppData, shared: boolean) {
  const ids = sharedIds(d), keep = (id: string | undefined) => ids.has(id ?? '') === shared
  return { workspaces: d.workspaces.filter(w => keep(w.id)), tasks: d.tasks.filter(t => keep(t.workspaceId)), notes: d.notes.filter(n => keep(n.workspaceId)) }
}

/**
 * `next` with its shared content replaced by the current one. Undo, a backup or anything else that
 * replaces the whole document must not change what belongs to other people too. A private item with
 * the id of a shared one (a copy from before it was shared) is left out, and one that was shared in
 * `next` but is private now stays: it is its only copy.
 */
export function keepShared(current: AppData, next: AppData): AppData {
  const mine = pick(next, false), theirs = pick(current, true)
  const tasks = new Set(theirs.tasks.map(t => t.id)), notes = new Set(theirs.notes.map(n => n.id)), workspaces = new Set(theirs.workspaces.map(w => w.id))
  const now = pick(current, false), then = pick(next, true), places = new Set(mine.workspaces.map(w => w.id))
  const movedOut = <T extends { id: string; workspaceId?: string }>(items: T[], old: T[]) => {
    const ids = new Set(old.map(x => x.id))
    return items.filter(x => ids.has(x.id)).map(x => places.has(x.workspaceId ?? '') ? x : { ...x, workspaceId: 'geral' })
  }
  return {
    ...next,
    workspaces: [...mine.workspaces.filter(w => !workspaces.has(w.id)), ...theirs.workspaces],
    tasks: [...mine.tasks.filter(t => !tasks.has(t.id)), ...movedOut(now.tasks, then.tasks), ...theirs.tasks],
    notes: [...mine.notes.filter(n => !notes.has(n.id)), ...movedOut(now.notes, then.notes), ...theirs.notes],
  }
}

/** The document without shared content. */
export const withoutShared = (d: AppData): AppData => ({ ...d, ...pick(d, false) })

/** Whether two documents differ only in shared content, which undo does not restore. */
export const samePrivate = (a: AppData, b: AppData) =>
  JSON.stringify(withoutShared(a)) === JSON.stringify(withoutShared(b))

type Placed = { id: string; pos?: number }
const before = (a: Placed, b: Placed) => a.pos! < b.pos! || (a.pos === b.pos && a.id < b.id)

/**
 * Gives positions to the items of one workspace so that they sort in the order of the list, changing
 * as few as possible: everyone sees the positions, and each one changed is a row to upload.
 */
export function placeItems(items: Placed[]) {
  const has = (x: Placed) => typeof x.pos === 'number' && Number.isFinite(x.pos)
  if (items.every((x, i) => has(x) && (!i || before(items[i - 1], x)))) return
  // The longest run of items already in order stays where it is.
  const tails: number[] = [], previous: number[] = []
  items.forEach((x, i) => {
    if (!has(x)) return
    let lo = 0, hi = tails.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (before(items[tails[mid]], x)) lo = mid + 1; else hi = mid }
    previous[i] = lo ? tails[lo - 1] : -1
    tails[lo] = i
  })
  const kept = new Set<number>()
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = previous[i]) kept.add(i)
  const placed = items.map((x, i) => kept.has(i) ? x.pos! : NaN)
  for (let i = 0; i < items.length; i++) {
    if (kept.has(i)) continue
    let end = i
    while (end < items.length && !kept.has(end)) end++
    const low = i ? placed[i - 1] : undefined, high = end < items.length ? placed[end] : undefined, n = end - i
    for (let k = 0; k < n; k++) {
      placed[i + k] = low !== undefined && high !== undefined ? low + (high - low) * (k + 1) / (n + 1)
        : low !== undefined ? low + k + 1 : high !== undefined ? high - n + k : k
    }
    i = end - 1
  }
  // Equal neighbours, or no number left between them: number the whole workspace again.
  const crowded = placed.some((p, i) => i > 0 && !before({ id: items[i - 1].id, pos: placed[i - 1] }, { id: items[i].id, pos: p }))
  items.forEach((x, i) => { x.pos = crowded ? i : placed[i] })
}

/** Prepares a changed document: positions for shared items, and none of the shared fields on private ones. */
export function placeShared(prev: AppData, next: AppData) {
  const ids = sharedIds(next)
  if (!ids.size && !sharedIds(prev).size) return
  const settle = (items: (Task | WorkspaceNote)[], old: (Task | WorkspaceNote)[]) => {
    const from = new Map(old.map(x => [x.id, x.workspaceId])), groups = new Map<string, Placed[]>()
    for (const x of items) {
      const id = x.workspaceId ?? 'geral'
      if (!ids.has(id) || (from.has(x.id) && from.get(x.id) !== id)) { delete x.pos; delete x.by }
      if (!ids.has(id) && 'notify' in x) delete x.notify
      if (ids.has(id)) groups.set(id, [...(groups.get(id) ?? []), x])
    }
    groups.forEach(placeItems)
  }
  settle(next.tasks, prev.tasks)
  settle(next.notes, prev.notes)
}
