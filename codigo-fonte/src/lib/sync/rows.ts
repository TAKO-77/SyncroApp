import { DEFAULT_LANGUAGE, isLanguage } from '../i18n/languages.ts'
import { sharedIds } from './shared.ts'
import type { AppData, Effort, Priority, ReminderLead, ReminderRepeat, Rep, Sleep, Task, TaskWorkspace, WorkspaceNote } from '../../types'

// Maps the local AppData document to the Supabase tables and back.

export const TABLES = ['profiles', 'workspaces', 'tasks', 'event_categories', 'day_categories', 'events', 'finances', 'special_days', 'workspace_notes', 'reminders'] as const
/** Content of shared workspaces. Their rows are keyed by `sharedKey`, because an id is only unique within a workspace. */
export const SHARED_TABLES = ['shared_tasks', 'shared_notes'] as const
export type SharedTable = typeof SHARED_TABLES[number]
export type Table = typeof TABLES[number] | SharedTable
const ALL_TABLES: readonly Table[] = [...TABLES, ...SHARED_TABLES]
export const isShared = (table: Table): table is SharedTable => (SHARED_TABLES as readonly string[]).includes(table)
export const sharedKey = (workspaceId: string, id: string) => `${workspaceId}/${id}`
/** The workspace and the id within it; a workspace id never has a slash. */
export function splitKey(key: string): { workspaceId: string; id: string } {
  const at = key.indexOf('/')
  return { workspaceId: key.slice(0, at), id: key.slice(at + 1) }
}
export type Row = Record<string, unknown>
export type Rows = Record<Table, Record<string, Row>>
/** Keys set and removed in an object column. */
export interface MapPatch { set: Record<string, unknown>; del: string[] }
/**
 * `fields` lists the columns changed locally; without it (new rows, deletes) the whole row is sent.
 * `maps` holds the key-level change of object columns, so edits to other keys elsewhere are kept.
 */
export interface SyncOp { table: Table; id: string; row: Row; deleted: boolean; fields?: string[]; maps?: Record<string, MapPatch> }

export const PROFILE_ID = 'profile'
const FIELDS: Record<Table, readonly string[]> = {
  profiles: ['name', 'photo', 'sleep', 'reset', 'notify_tasks', 'language'],
  workspaces: ['id', 'name', 'notes', 'position'],
  tasks: ['id', 'title', 'due', 'due_time', 'priority', 'done', 'done_at', 'effort', 'workspace_id', 'parent_id', 'notes', 'position'],
  event_categories: ['id', 'name', 'color', 'position'],
  day_categories: ['id', 'name', 'color', 'icon', 'position'],
  events: ['id', 'title', 'date', 'start_time', 'end_time', 'rep', 'days', 'category_id', 'color', 'done', 'exceptions', 'position'],
  finances: ['id', 'type', 'kind', 'name', 'amount', 'date', 'end_month', 'category_id', 'position'],
  special_days: ['id', 'name', 'category_id', 'start_date', 'end_date', 'time', 'end_time', 'notes', 'yearly', 'position'],
  workspace_notes: ['id', 'workspace_id', 'text', 'position'],
  shared_tasks: ['workspace_id', 'id', 'title', 'due', 'due_time', 'priority', 'done', 'done_at', 'effort', 'parent_id', 'notes', 'position', 'notify', 'created_by'],
  shared_notes: ['workspace_id', 'id', 'text', 'position', 'created_by'],
  reminders: ['id', 'title', 'date', 'time', 'frequency', 'every_hours', 'lead_time', 'end_date', 'done_until', 'done_at', 'position'],
}

/** The columns to upload: only the server sets who added a shared item. */
export function withoutAuthor(row: Row): Row { const { created_by: _author, ...rest } = row; return rest }

/** Keeps only the synced columns, in a fixed order, so rows can be compared as JSON. */
function canonical(table: Table, row: Row): Row {
  const out: Row = {}
  for (const f of FIELDS[table]) out[f] = f === 'amount' || f === 'position' || f === 'every_hours' ? Number(row[f] ?? 0) : row[f] ?? null
  return out
}

const byId = <T extends { id: string }>(table: Table, items: T[], map: (item: T, position: number) => Row) =>
  Object.fromEntries(items.map((item, i) => [item.id, canonical(table, map(item, i))]))

const taskColumns = (t: Task) => ({ id: t.id, title: t.t, due: t.due || null, due_time: t.dueTime || null, priority: t.p, done: t.d, done_at: t.doneAt || null, effort: t.effort || null, workspace_id: t.workspaceId ?? 'geral', parent_id: t.parentId || null, notes: t.n ?? '' })
const bySharedKey = <T extends { id: string; workspaceId?: string }>(table: Table, items: T[], map: (item: T) => Row) =>
  Object.fromEntries(items.map(item => [sharedKey(item.workspaceId!, item.id), canonical(table, map(item))]))

export function toRows(d: AppData): Rows {
  // Private positions are places in the private lists only, so shared changes never touch private rows.
  const shared = sharedIds(d), isPrivate = (x: { workspaceId?: string }) => !shared.has(x.workspaceId ?? 'geral'), notes = d.notes ?? []
  return {
    profiles: { [PROFILE_ID]: canonical('profiles', { name: d.name ?? '', photo: d.photo ?? null, sleep: d.sleep, reset: d.reset ?? '', notify_tasks: d.notifyTasks ?? true, language: d.language ?? DEFAULT_LANGUAGE }) },
    workspaces: byId('workspaces', d.workspaces.filter(w => !w.shared), (w, position) => ({ ...w, notes: d.taskNotes?.[w.id] ?? '', position })),
    tasks: byId('tasks', d.tasks.filter(isPrivate), (t, position) => ({ ...taskColumns(t), position })),
    event_categories: byId('event_categories', d.cats, (c, position) => ({ ...c, position })),
    day_categories: byId('day_categories', d.dayCats, (c, position) => ({ ...c, icon: c.icon ?? null, position })),
    events: byId('events', d.ev, (e, position) => ({ id: e.id, title: e.title, date: e.date, start_time: e.start, end_time: e.end, rep: e.rep, days: e.days ?? null, category_id: e.cat, color: e.color ?? null, done: e.done ?? {}, exceptions: e.ex ?? null, position })),
    finances: byId('finances', d.fin, (f, position) => ({ id: f.id, type: f.t, kind: f.k, name: f.n, amount: f.a, date: f.date, end_month: f.end ?? '', category_id: f.c ?? '', position })),
    special_days: byId('special_days', d.days, (x, position) => ({ id: x.id, name: x.n, category_id: x.ty, start_date: x.s, end_date: x.e || null, time: x.h ?? '', end_time: x.h ? x.he ?? '' : '', notes: x.o ?? '', yearly: x.y, position })),
    workspace_notes: byId('workspace_notes', notes.filter(isPrivate), (n, position) => ({ id: n.id, workspace_id: n.workspaceId, text: n.text, position })),
    reminders: byId('reminders', d.reminders ?? [], (r, position) => ({ id: r.id, title: r.title, date: r.date, time: r.time, frequency: r.repeat, every_hours: r.repeat === 'hourly' ? Math.min(23, Math.max(1, Math.round(r.every || 1))) : 0, lead_time: r.lead, end_date: r.until || null, done_until: r.doneUntil, done_at: r.doneAt || null, position })),
    shared_tasks: bySharedKey('shared_tasks', d.tasks.filter(t => !isPrivate(t)), t => ({ ...taskColumns(t), position: t.pos, notify: t.notify?.length ? t.notify : null, created_by: t.by ?? null })),
    shared_notes: bySharedKey('shared_notes', notes.filter(n => !isPrivate(n)), n => ({ workspace_id: n.workspaceId, id: n.id, text: n.text, position: n.pos, created_by: n.by ?? null })),
  }
}

const ordered = (rows: Record<string, Row>) => Object.values(rows).sort((a, b) => Number(a.position) - Number(b.position))
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const opt = <T>(v: unknown) => (v === null || v === undefined ? undefined : v as T)

const toTask = (t: Row): Task => ({ id: str(t.id), t: str(t.title), due: str(t.due), p: t.priority as Priority, d: Boolean(t.done), effort: (t.effort ?? '') as Effort | '', workspaceId: str(t.workspace_id) || 'geral', ...(t.due_time ? { dueTime: str(t.due_time) } : {}), ...(t.done_at ? { doneAt: str(t.done_at) } : {}), ...(t.notes ? { n: str(t.notes) } : {}), ...(t.parent_id ? { parentId: str(t.parent_id) } : {}) })

/** Shared rows of the given workspaces, in the order every member sees. */
const sharedOrdered = (rows: Record<string, Row>, workspaces: Set<string>) => Object.values(rows).filter(r => workspaces.has(str(r.workspace_id)))
  .sort((a, b) => str(a.workspace_id).localeCompare(str(b.workspace_id)) || Number(a.position) - Number(b.position) || (str(a.id) < str(b.id) ? -1 : 1))

/**
 * One item per id. A shared item this person added hides a private copy left by an old version of the
 * app. One added by somebody else never hides anything of theirs: former members know the ids of
 * what was moved out of a shared workspace. An item without author was added here and not read back yet.
 */
function uniqueItems<T extends { id: string; by?: string }>(own: T[], shared: T[], me: string): T[] {
  const mine = (x: T) => !x.by || x.by === me, chosen = new Map<string, T>()
  for (const x of shared) { const other = chosen.get(x.id); if (!other || (!mine(other) && mine(x))) chosen.set(x.id, x) }
  const hides = (x: T | undefined) => !!x && mine(x), kept = own.filter(x => !hides(chosen.get(x.id))), ids = new Set(kept.map(x => x.id))
  return [...kept, ...shared.filter(x => chosen.get(x.id) === x && !ids.has(x.id))]
}
const author = (r: Row) => (r.created_by ? { by: str(r.created_by) } : {})

/** Rebuilds the AppData fields that are stored in the cloud; `base` supplies anything else, including which workspaces are shared. `me` is the account. */
export function fromRows(rows: Rows, base: AppData, me = ''): AppData {
  const p = rows.profiles[PROFILE_ID]
  const workspaces = ordered(rows.workspaces), shared = base.workspaces.filter(w => w.shared), ids = new Set(shared.map(w => w.id))
  return {
    ...base,
    name: p ? str(p.name) || undefined : base.name,
    photo: p ? opt<string>(p.photo) : base.photo,
    sleep: p?.sleep ? p.sleep as Sleep : base.sleep,
    reset: p ? str(p.reset) : base.reset,
    notifyTasks: p ? p.notify_tasks !== false : base.notifyTasks,
    language: p && isLanguage(p.language) ? p.language : base.language,
    workspaces: [...workspaces.filter(w => !ids.has(str(w.id))).map(w => ({ id: str(w.id), name: str(w.name) })), ...shared],
    taskNotes: Object.fromEntries(workspaces.filter(w => w.notes).map(w => [str(w.id), str(w.notes)])),
    tasks: uniqueItems(ordered(rows.tasks).map(toTask), sharedOrdered(rows.shared_tasks, ids).map(t => ({ ...toTask(t), pos: Number(t.position), ...(Array.isArray(t.notify) && t.notify.length ? { notify: t.notify as string[] } : {}), ...author(t) })), me),
    cats: ordered(rows.event_categories).map(c => ({ id: str(c.id), name: str(c.name), color: str(c.color) })),
    dayCats: ordered(rows.day_categories).map(c => ({ id: str(c.id), name: str(c.name), color: str(c.color), ...(c.icon ? { icon: str(c.icon) } : {}) })),
    ev: ordered(rows.events).map(e => ({ id: str(e.id), title: str(e.title), date: str(e.date), start: str(e.start_time), end: str(e.end_time), rep: e.rep as Rep, cat: str(e.category_id), done: (e.done ?? {}) as Record<string, boolean>, ...(e.days ? { days: e.days as number[] } : {}), ...(e.color ? { color: str(e.color) } : {}), ...(e.exceptions ? { ex: e.exceptions as AppData['ev'][number]['ex'] } : {}) })),
    fin: ordered(rows.finances).map(f => ({ id: str(f.id), t: f.type as 'in' | 'out', k: f.kind as 'rec' | 'one', n: str(f.name), a: Number(f.amount), date: str(f.date), end: str(f.end_month), c: str(f.category_id) })),
    days: ordered(rows.special_days).map(x => ({ id: str(x.id), n: str(x.name), ty: str(x.category_id), s: str(x.start_date), e: str(x.end_date), h: str(x.time), he: str(x.end_time), o: str(x.notes), y: Boolean(x.yearly) })),
    notes: uniqueItems<WorkspaceNote>(ordered(rows.workspace_notes).map(n => ({ id: str(n.id), workspaceId: str(n.workspace_id), text: str(n.text) })),
      sharedOrdered(rows.shared_notes, ids).map(n => ({ id: str(n.id), workspaceId: str(n.workspace_id), text: str(n.text), pos: Number(n.position), ...author(n) })), me),
    reminders: ordered(rows.reminders).map(r => ({ id: str(r.id), title: str(r.title), date: str(r.date), time: str(r.time), repeat: r.frequency as ReminderRepeat, ...(Number(r.every_hours) ? { every: Number(r.every_hours) } : {}), lead: str(r.lead_time) as ReminderLead, until: str(r.end_date), doneUntil: str(r.done_until), doneAt: str(r.done_at) })),
  }
}

/** Row-level changes needed to turn `prev` into `next`. Removed rows become soft deletes. */
export function diffRows(prev: Rows, next: Rows): SyncOp[] {
  const ops: SyncOp[] = []
  for (const table of ALL_TABLES) {
    const a = prev[table], b = next[table]
    for (const [id, row] of Object.entries(b)) {
      if (!a[id]) { ops.push({ table, id, row, deleted: false }); continue }
      const fields = FIELDS[table].filter(f => f !== 'created_by' && JSON.stringify(a[id][f]) !== JSON.stringify(row[f]))
      if (!fields.length) continue
      const maps: Record<string, MapPatch> = {}
      for (const f of fields) { const p = mapPatch(a[id][f], row[f]); if (p) maps[f] = p }
      ops.push({ table, id, row, deleted: false, fields, ...(Object.keys(maps).length ? { maps } : {}) })
    }
    for (const [id, row] of Object.entries(a)) if (!b[id]) ops.push({ table, id, row, deleted: true })
  }
  return ops
}

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
/** Key-level change of an object column (e.g. events.done by date), or undefined when the column is not an object. */
function mapPatch(prev: unknown, next: unknown): MapPatch | undefined {
  if (!isMap(next) || (prev != null && !isMap(prev))) return undefined
  const before = (prev ?? {}) as Record<string, unknown>
  const set: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(next)) if (JSON.stringify(before[k]) !== JSON.stringify(v)) set[k] = v
  return { set, del: Object.keys(before).filter(k => !(k in next)) }
}

/** Combines a queued operation with a newer one for the same row, keeping every changed column. */
export function coalesce(prev: SyncOp | undefined, next: SyncOp): SyncOp {
  if (!prev || !next.fields) return next
  // A row created (or deleted) locally and not yet sent must still be sent whole.
  if (!prev.fields || prev.deleted) return { table: next.table, id: next.id, row: next.row, deleted: false }
  const fields = [...new Set([...prev.fields, ...next.fields])]
  const maps: Record<string, MapPatch> = {}
  for (const f of fields) {
    // undefined: the operation did not touch the column; null: it replaced the whole value.
    const a = prev.fields.includes(f) ? prev.maps?.[f] ?? null : undefined
    const b = next.fields.includes(f) ? next.maps?.[f] ?? null : undefined
    if (a === null || b === null) continue
    if (!a || !b) { maps[f] = (a ?? b)!; continue }
    const set = { ...a.set, ...b.set }
    for (const k of b.del) delete set[k]
    maps[f] = { set, del: [...new Set([...a.del.filter(k => !(k in b.set)), ...b.del])] }
  }
  return { table: next.table, id: next.id, row: next.row, deleted: false, fields, ...(Object.keys(maps).length ? { maps } : {}) }
}

/**
 * Row to upload: the current server values with only the locally changed columns replaced,
 * so edits made on another device to other columns of the same row are kept. Object columns
 * only change the keys edited locally.
 */
export function mergeWithServer(op: SyncOp, server: Row | undefined): Row {
  if (!op.fields || !server) return op.row
  const out = canonical(op.table, server)
  for (const f of op.fields) {
    const patch = op.maps?.[f]
    if (!patch) { out[f] = op.row[f]; continue }
    const merged: Record<string, unknown> = isMap(out[f]) ? { ...out[f] } : {}
    for (const k of patch.del) delete merged[k]
    out[f] = Object.assign(merged, patch.set)
  }
  return out
}

const KIND: Partial<Record<Table, string>> = { tasks: 'task', shared_tasks: 'task', workspace_notes: 'note', shared_notes: 'note' }
/**
 * Moving an item between a private and a shared workspace (or two shared ones) is a new row in one
 * place and a delete in the other. Returns, for each such delete, the key of the new row: the delete
 * may only be sent after that row is saved, or a refused row would lose the item.
 */
export function heldDeletes(ops: SyncOp[]): Map<string, string> {
  const item = (op: SyncOp) => `${KIND[op.table]}:${isShared(op.table) ? splitKey(op.id).id : op.id}`
  const added = new Map(ops.filter(op => KIND[op.table] && !op.deleted && !op.fields).map(op => [item(op), `${op.table}:${op.id}`]))
  const held = new Map<string, string>()
  for (const op of ops) {
    const target = op.deleted && KIND[op.table] ? added.get(item(op)) : undefined
    if (target) held.set(`${op.table}:${op.id}`, target)
  }
  return held
}

/** What the server has for one shared workspace: everything in use when `full`, otherwise only what changed. */
export interface SharedPull { id: string; full: boolean; changes: { table: SharedTable; row: Row }[] }

/**
 * The document after a pull of shared workspaces. `workspaces` is the caller's current list: the content
 * of any other shared workspace leaves this device, because access to it was lost. Private rows come in
 * the same step: an item that moved out of a shared workspace is hidden until its old copy is gone.
 */
export function applySharedPull(data: AppData, workspaces: TaskWorkspace[], pulls: SharedPull[], pending: Set<string>, own: { table: Table; row: Row }[] = [], me = ''): AppData {
  const merged = applyRemote(toRows(data), [...own, ...pulls.flatMap(p => p.changes)], pending)
  for (const { id, full, changes } of pulls) {
    if (!full) continue
    const present = new Set(changes.map(c => `${c.table}:${sharedKey(id, str(c.row.id))}`))
    for (const table of SHARED_TABLES) for (const key of Object.keys(merged[table])) {
      if (splitKey(key).workspaceId === id && !present.has(`${table}:${key}`) && !pending.has(`${table}:${key}`)) delete merged[table][key]
    }
  }
  return fromRows(merged, { ...data, workspaces }, me)
}

export const emptyRows = (): Rows => Object.fromEntries(ALL_TABLES.map(t => [t, {}])) as unknown as Rows

/** Applies rows pulled from the server, skipping rows with local changes still waiting to be sent. */
export function applyRemote(local: Rows, remote: { table: Table; row: Row }[], pending: Set<string>): Rows {
  const next = Object.fromEntries(ALL_TABLES.map(t => [t, { ...local[t] }])) as unknown as Rows
  for (const { table, row } of remote) {
    const id = table === 'profiles' ? PROFILE_ID : isShared(table) ? sharedKey(str(row.workspace_id), str(row.id)) : String(row.id)
    if (pending.has(`${table}:${id}`)) continue
    if (row.deleted) delete next[table][id]
    // The author's account is gone: without this the item would look like it was added here.
    else next[table][id] = canonical(table, isShared(table) && !row.created_by ? { ...row, created_by: 'unknown' } : row)
  }
  return next
}
