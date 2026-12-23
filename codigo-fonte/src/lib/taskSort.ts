import type { Task } from '../types'
import { dueKey } from './taskDue.ts'
import { effortRank, priorityRank } from './tasks.ts'

export type SortBy = 'priority' | 'effort' | 'due' | 'custom'
export type SortMap = Record<string, SortBy>

const OLD_KEYS = { single: 'syncro-task-sort', byWorkspace: 'syncro-task-sort-by-workspace', geralOrder: 'syncro-task-order-geral' }
/** Where this device keeps an account's choices: every account has a Geral workspace, so they can't share them. */
export const sortKeys = (userId: string) => ({ single: `${OLD_KEYS.single}:${userId}`, byWorkspace: `${OLD_KEYS.byWorkspace}:${userId}`, geralOrder: `${OLD_KEYS.geralOrder}:${userId}` })
/** The keys from when a device had a single account, with the ones that replace them. */
export const sortKeyMoves = (userId: string): [from: string, to: string][] => {
  const keys = sortKeys(userId)
  return (Object.keys(OLD_KEYS) as (keyof typeof OLD_KEYS)[]).map(k => [OLD_KEYS[k], keys[k]])
}

const isSort = (v: unknown): v is SortBy => v === 'priority' || v === 'effort' || v === 'due' || v === 'custom'

/** The single sort saved before each workspace had its own; used until a workspace gets a choice. */
export const parseSort = (raw: string | null): SortBy => isSort(raw) ? raw : 'priority'

/** The saved sort of each workspace, ignoring anything invalid. */
export function parseSortMap(raw: string | null): SortMap {
  try {
    const value: unknown = JSON.parse(raw ?? '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, SortBy] => isSort(entry[1])))
  } catch { return {} }
}

export const withSort = (map: SortMap, workspaceId: string, sort: SortBy): SortMap => ({ ...map, [workspaceId]: sort })

export function withoutSort(map: SortMap, workspaceId: string): SortMap {
  const { [workspaceId]: _removed, ...rest } = map
  return rest
}

/** A saved list of task ids, or null when there is none. */
export function parseOrder(raw: string | null): string[] | null {
  try {
    const value: unknown = JSON.parse(raw ?? 'null')
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : null
  } catch { return null }
}

/** Tasks in the order of the list. Those not in it (new tasks) go last, keeping their order. */
export function orderByIds<T extends { id: string }>(tasks: T[], order: string[]): T[] {
  const rank = new Map(order.map((id, index) => [id, index]))
  return tasks.map((task, index) => ({ task, index, at: rank.get(task.id) ?? Infinity }))
    .sort((a, b) => a.at === b.at ? a.index - b.index : a.at - b.at)
    .map(x => x.task)
}

/** The full order after a drag: the rows shown take the places they already held, so hidden tasks stay where they are. */
export function movedOrder(all: string[], shown: string[]): string[] {
  const moved = new Set(shown)
  let next = 0
  return all.map(id => moved.has(id) ? shown[next++] : id)
}

/** Tasks in the order the user chose; ties keep the order of the list. */
export function sortTasks(tasks: Task[], sortBy: SortBy): Task[] {
  const compare: Record<SortBy, (a: Task, b: Task) => number> = {
    custom: () => 0,
    priority: (a, b) => priorityRank(a.p) - priorityRank(b.p),
    effort: (a, b) => effortRank(a.effort) - effortRank(b.effort),
    due: (a, b) => dueKey(a).localeCompare(dueKey(b)),
  }
  return [...tasks].sort(compare[sortBy])
}

/** Puts the tasks in `ids` in that order, in the places they already hold among all the tasks. */
export function reorderTasks(tasks: Task[], ids: string[]): Task[] {
  const byId = new Map(tasks.map(t => [t.id, t]))
  return movedOrder(tasks.map(t => t.id), ids).map(id => byId.get(id)!)
}
