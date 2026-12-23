import { create } from 'zustand'
import { supabase } from '../supabase'
import { sortKeyMoves } from '../taskSort'
import { moveItem, readItem, readJson as read, remindersCheckedKey, removeItem, writeItem, writeJson as write } from '../storage'
import { emptyData, parseAppData } from '../schema'
import { deviceLanguage } from '../i18n/useT'
import { LEGACY_KEY, cacheKey, isCached, readData, setCommitListener, useStore } from '../../store/useStore'
import type { AppData, WorkspaceMember } from '../../types'
import { listen, stopListening } from './live'
import { withoutShared } from './shared'
import { PROFILE_ID, SHARED_TABLES, TABLES, applyRemote, applySharedPull, coalesce, diffRows, emptyRows, fromRows, heldDeletes, isShared, mergeWithServer, splitKey, toRows, withoutAuthor, type Row, type Rows, type SharedPull, type SharedTable, type SyncOp, type Table } from './rows'

// Local-first sync: every change is applied to the local cache immediately and queued in
// an outbox that is uploaded in the background. Remote changes are pulled by updated_at.
// Shared workspaces have their own tables, upload and cursors, because other people write to them too.

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'error'
interface SyncState { status: SyncStatus; pending: number; rejected: number; lastSync: string | null; /** When the shared workspaces were last read from the server. */ sharedAt: number | null; /** Changes that could not be uploaded because access to a shared workspace ended. */ lost: { name: string; edits: number }[] }
export const useSync = create<SyncState>(() => ({ status: 'idle', pending: 0, rejected: 0, lastSync: null, sharedAt: null, lost: [] }))

/** `sent` is the row of the first attempt to add a shared item, whose answer may have been lost. */
type QueuedOp = SyncOp & { seq: number; sent?: Row }
const PULL_OVERLAP_MS = 2 * 60 * 1000
const PULL_INTERVAL_MS = 60 * 1000
const PAGE = 1000
// The server removes deleted shared rows after 30 days, so an older copy is read again in full.
const SHARED_FULL_MS = 25 * 24 * 60 * 60 * 1000
/** `since` is the newest row read and `seen` when it was read. */
type SharedCursors = Record<string, { since: string | null; seen: number }>

let userId: string | null = null
// Incremented on every start/stop so work from a previous session is discarded.
let generation = 0
let outbox: Record<string, QueuedOp> = {}
let seq = 0
let flushing: Promise<void> | null = null
let pulling: Promise<void> | null = null
// Set when a pull is requested (or discarded) while another runs, so a newer change is not missed.
let pullAgain = false
// Bumped after every upload so a pull that overlapped one does not apply rows older than the upload.
let uploads = 0
let flushTimer: number | undefined
let retryTimer: number | undefined
let retryDelay = 5000
let pullTimer: number | undefined
let liveTimer: number | undefined
// Announced changes not read yet: workspace ids, and null for the list of workspaces itself.
let announced = new Set<string | null>()
// Other people are waiting for changes to shared content, so they leave sooner.
const FLUSH_MS = 600, SHARED_FLUSH_MS = 100, LIVE_MS = 60
const keys = (id: string) => ({ outbox: `syncro-outbox:${id}`, pulled: `syncro-pulled:${id}`, rejected: `syncro-rejected:${id}`, shared: `syncro-shared-2:${id}` })
// The first cursors, from before shared items had an author; without them everything is read again once.
const oldSharedKey = (id: string) => `syncro-shared:${id}`
/** Pending uploads saved for this account on this device. */
export const pendingOps = (id: string) => Object.keys(userId === id ? outbox : read<Record<string, QueuedOp>>(keys(id).outbox, {})).length
/** Changes the server refused; they are kept so they are not lost silently. */
export const rejectedOps = (id: string) => read<QueuedOp[]>(keys(id).rejected, []).length

/** Removes this account's local copy; only call it when nothing is waiting to upload and nothing was rejected. */
export function clearLocalCopy(id: string) {
  for (const key of [cacheKey(id), keys(id).outbox, keys(id).pulled, keys(id).rejected, keys(id).shared, remindersCheckedKey(id)]) removeItem(key)
}
const opKey = (op: { table: Table; id: string }) => `${op.table}:${op.id}`

function saveOutbox() {
  if (!userId) return
  write(keys(userId).outbox, outbox)
  useSync.setState({ pending: Object.keys(outbox).length })
}

function enqueue(ops: SyncOp[]) {
  if (!ops.length) return
  for (const op of ops) {
    const queued = outbox[opKey(op)]
    outbox[opKey(op)] = { ...coalesce(queued, op), seq: ++seq, ...(queued?.sent ? { sent: queued.sent } : {}) }
  }
  saveOutbox()
  clearTimeout(flushTimer)
  flushTimer = window.setTimeout(() => void flush(), ops.some(op => isShared(op.table)) ? SHARED_FLUSH_MS : FLUSH_MS)
}


const toServer = (op: QueuedOp, uid: string): Row =>
  op.table === 'profiles' ? { ...op.row, user_id: uid } : { ...op.row, user_id: uid, deleted: op.deleted }
const conflictTarget = (table: Table) => (table === 'profiles' ? 'user_id' : 'user_id,id')
// Invalid data (constraint or type errors) will never succeed; anything else is retried later.
const isPermanent = (code?: string) => !!code && /^(22|23)/.test(code)

/** Current server rows for the operations that change only some columns; null when they cannot be read. */
async function serverRows(table: Table, ops: QueuedOp[], uid: string): Promise<Map<string, Row> | null> {
  const ids = ops.filter(op => op.fields).map(op => op.id)
  const out = new Map<string, Row>()
  for (let i = 0; i < ids.length; i += 100) {
    const q = supabase.from(table).select('*').eq('user_id', uid)
    const { data, error } = await (table === 'profiles' ? q : q.in('id', ids.slice(i, i + 100)))
    if (error) return null
    for (const row of data as Row[]) out.set(table === 'profiles' ? PROFILE_ID : String(row.id), row)
  }
  return out
}

async function upload(table: Table, ops: QueuedOp[], uid: string): Promise<UploadResult> {
  const server = await serverRows(table, ops, uid)
  if (!server) return { done: [], rejected: [], retry: true }
  const rows = ops.map(op => toServer({ ...op, row: mergeWithServer(op, server.get(op.id)) }, uid))
  const { error } = await supabase.from(table).upsert(rows, { onConflict: conflictTarget(table) })
  uploads++
  if (!error) return { done: ops, rejected: [], retry: false }
  if (!isPermanent(error.code) || ops.length === 1) return isPermanent(error.code) ? { done: [], rejected: ops, retry: false } : { done: [], rejected: [], retry: true }
  // One bad row should not block the rest of the batch.
  const results = await Promise.all(ops.map(op => upload(table, [op], uid)))
  return { done: results.flatMap(r => r.done), rejected: results.flatMap(r => r.rejected), retry: results.some(r => r.retry) }
}

/** Reads these shared workspaces in full on the next pull, for when the local copy may have rows the server refused or lost. */
function forgetShared(uid: string, ids: Iterable<string>) {
  const cursors = read<SharedCursors>(keys(uid).shared, {})
  for (const id of ids) delete cursors[id]
  write(keys(uid).shared, cursors)
  pullAgain = true
}
/** Reads the private rows in full on the next pull. */
function forgetPrivate(uid: string) {
  removeItem(keys(uid).pulled)
  pullAgain = true
}

interface UploadResult { done: QueuedOp[]; rejected: QueuedOp[]; retry: boolean }
const inGroups = async <T>(items: T[], size: number, run: (group: T[]) => Promise<UploadResult>): Promise<UploadResult> => {
  const total: UploadResult = { done: [], rejected: [], retry: false }
  for (let i = 0; i < items.length; i += size) {
    const r = await run(items.slice(i, i + size))
    total.done.push(...r.done); total.rejected.push(...r.rejected); total.retry ||= r.retry
  }
  return total
}
const outcome = (ops: QueuedOp[], code?: string): UploadResult =>
  isPermanent(code) ? { done: [], rejected: ops, retry: false } : { done: [], rejected: [], retry: true }
const sharedRow = (op: QueuedOp): Row => ({ ...withoutAuthor(op.row), deleted: false })
/** Every value except the keys, which the database does not let anyone change. */
const sharedValues = (op: QueuedOp): Row => { const { workspace_id: _workspace, id: _id, ...values } = sharedRow(op); return values }

async function addShared(table: SharedTable, ops: QueuedOp[]): Promise<UploadResult> {
  for (const op of ops) { const queued = outbox[opKey(op)]; if (queued && !queued.sent) queued.sent = op.row }
  saveOutbox()
  const { data, error } = await supabase.from(table).upsert(ops.map(sharedRow), { onConflict: 'workspace_id,id', ignoreDuplicates: true }).select('workspace_id, id')
  uploads++
  if (error) return isPermanent(error.code) && ops.length > 1 ? inGroups(ops, 1, one => addShared(table, one)) : outcome(ops, error.code)
  // Rows that already existed: deleted before and back now, or sent by an attempt whose answer was lost.
  const added = new Set((data as Row[]).map(row => `${row.workspace_id}/${row.id}`)), existing = ops.filter(op => !added.has(op.id))
  const rest = await inGroups(existing, 1, async ([op]) => {
    const key = splitKey(op.id)
    if (op.sent) {
      // An earlier attempt may have added it, and others may have edited it since: send only what changed here.
      const values = Object.fromEntries(Object.entries(withoutAuthor(op.row)).filter(([f, v]) => JSON.stringify(v) !== JSON.stringify(op.sent![f])))
      const { data, error } = await supabase.from(table).update({ ...values, deleted: false }).eq('workspace_id', key.workspaceId).eq('id', key.id).eq('deleted', false).select('id')
      uploads++
      if (error) return outcome([op], error.code)
      if (data.length) return { done: [op], rejected: [], retry: false }
    }
    // It was deleted before, so this brings it back.
    const { error } = await supabase.from(table).update(sharedValues(op)).eq('workspace_id', key.workspaceId).eq('id', key.id)
    uploads++
    return error ? outcome([op], error.code) : { done: [op], rejected: [], retry: false }
  })
  return { ...rest, done: [...ops.filter(op => added.has(op.id)), ...rest.done] }
}

/** Whether this account still has access; changes to a workspace it lost match no rows and give no error. */
async function reachable(workspaceId: string): Promise<boolean> {
  const { data, error } = await supabase.from('shared_workspaces').select('id').eq('id', workspaceId).eq('status', 'active')
  return !error && data.length > 0
}
/** Keeps the changes waiting; the pull then drops them with the workspace and tells the person. */
function noAccess(): UploadResult {
  window.setTimeout(() => void pull(), 0)
  return { done: [], rejected: [], retry: true }
}

/** Sends only the changed columns, so two people editing different fields of a task never undo each other. */
async function editShared(uid: string, table: SharedTable, op: QueuedOp): Promise<UploadResult> {
  const { workspaceId, id } = splitKey(op.id)
  const { data, error } = await supabase.from(table).update(Object.fromEntries(op.fields!.map(f => [f, op.row[f]])))
    .eq('workspace_id', workspaceId).eq('id', id).eq('deleted', false).select('id')
  uploads++
  if (error) return outcome([op], error.code)
  if (!data.length) {
    if (!await reachable(workspaceId)) return noAccess()
    // Someone deleted it: the deletion stays, and the next pull removes the local copy.
    forgetShared(uid, [workspaceId])
  }
  return { done: [op], rejected: [], retry: false }
}

async function deleteShared(table: SharedTable, ops: QueuedOp[]): Promise<UploadResult> {
  const byWorkspace = new Map<string, QueuedOp[]>()
  for (const op of ops) { const { workspaceId } = splitKey(op.id); byWorkspace.set(workspaceId, [...(byWorkspace.get(workspaceId) ?? []), op]) }
  return inGroups([...byWorkspace], 1, ([[workspaceId, list]]) => inGroups(list, 100, async group => {
    const { data, error } = await supabase.from(table).update({ deleted: true }).eq('workspace_id', workspaceId).in('id', group.map(op => splitKey(op.id).id)).select('id')
    uploads++
    if (!error && !data.length && !await reachable(workspaceId)) return noAccess()
    return error ? outcome(group, error.code) : { done: group, rejected: [], retry: false }
  }))
}

async function uploadShared(uid: string, table: SharedTable, ops: QueuedOp[]): Promise<UploadResult> {
  const results = [
    await inGroups(ops.filter(op => !op.deleted && !op.fields), 200, group => addShared(table, group)),
    // Different rows, so a few at a time.
    await inGroups(ops.filter(op => !op.deleted && op.fields), 8, async group => {
      const list = await Promise.all(group.map(op => editShared(uid, table, op)))
      return { done: list.flatMap(r => r.done), rejected: list.flatMap(r => r.rejected), retry: list.some(r => r.retry) }
    }),
    await deleteShared(table, ops.filter(op => op.deleted)),
  ]
  return { done: results.flatMap(r => r.done), rejected: results.flatMap(r => r.rejected), retry: results.some(r => r.retry) }
}

async function runFlush() {
  const uid = userId, gen = generation
  const batch = Object.values(outbox)
  if (!uid || !batch.length) return
  useSync.setState({ status: 'syncing' })
  let retry = false
  const rejected: QueuedOp[] = []
  // An item moved between workspaces is only deleted from the old one once the new one has it.
  const held = heldDeletes(batch), refused = new Set<string>()
  const send = async (table: Table, ops: QueuedOp[]): Promise<boolean> => {
    if (!ops.length) return true
    const r = await (isShared(table) ? uploadShared(uid, table, ops) : upload(table, ops, uid))
    if (gen !== generation) return false
    for (const op of [...r.done, ...r.rejected]) if (outbox[opKey(op)]?.seq === op.seq) delete outbox[opKey(op)]
    rejected.push(...r.rejected)
    for (const op of r.rejected) refused.add(opKey(op))
    retry ||= r.retry
    return true
  }
  // Profiles first so a new account exists before its rows; deletes after upserts.
  for (const table of [...TABLES, ...SHARED_TABLES]) {
    if (!await send(table, batch.filter(op => op.table === table && !held.has(opKey(op))).sort((a, b) => Number(a.deleted) - Number(b.deleted)))) return
  }
  for (const table of [...TABLES, ...SHARED_TABLES]) {
    const ready: QueuedOp[] = []
    for (const op of batch) {
      const target = op.table === table ? held.get(opKey(op)) : undefined
      if (!target) continue
      if (refused.has(target)) {
        // The move was refused, so the item stays where it was and is read again from there.
        if (outbox[opKey(op)]?.seq === op.seq) delete outbox[opKey(op)]
        if (isShared(op.table)) forgetShared(uid, [splitKey(op.id).workspaceId]); else forgetPrivate(uid)
        const to = target.slice(target.indexOf(':') + 1)
        if (to.includes('/')) forgetShared(uid, [splitKey(to).workspaceId])
      } else if (!outbox[target]) ready.push(op)
    }
    if (!await send(table, ready)) return
  }
  saveOutbox()
  if (rejected.length) {
    const log = [...read<QueuedOp[]>(keys(uid).rejected, []), ...rejected].slice(-50)
    write(keys(uid).rejected, log)
    useSync.setState({ rejected: log.length })
  }
  clearTimeout(retryTimer)
  if (retry) {
    useSync.setState({ status: navigator.onLine ? 'error' : 'offline' })
    retryTimer = window.setTimeout(() => void flush(), retryDelay)
    retryDelay = Math.min(retryDelay * 2, 5 * 60 * 1000)
    return
  }
  retryDelay = 5000
  useSync.setState({ status: useSync.getState().rejected ? 'error' : 'synced', lastSync: new Date().toISOString() })
  // Changes made while this flush was running.
  if (Object.keys(outbox).length) window.setTimeout(() => void flush(), 0)
  // Merged rows may carry columns changed on another device; fetch them now instead of waiting for the next pull.
  else if (batch.some(op => op.fields)) window.setTimeout(() => void pull(), 0)
}

export function flush(): Promise<void> {
  if (!flushing) flushing = runFlush().catch(() => { useSync.setState({ status: 'offline' }) }).finally(() => { flushing = null })
  return flushing
}

/**
 * Uploads what is waiting before the account closes, for at most `ms`. Returns whether what is still
 * waiting is saved on this device, to be sent the next time the account opens.
 */
export async function settle(ms: number): Promise<boolean> {
  // The second time takes what was changed while an upload was already running.
  const uploaded = !navigator.onLine ? undefined : flush().then(() => Object.keys(outbox).length ? flush() : undefined)
  if (uploaded) await Promise.race([uploaded, new Promise(resolve => setTimeout(resolve, ms))])
  return !userId || !Object.keys(outbox).length || write(keys(userId).outbox, outbox)
}

/** Fetches every row changed after `since` (all rows when null). Throws when offline. */
async function fetchChanges(since: string | null): Promise<{ table: Table; row: Row }[]> {
  const out: { table: Table; row: Row }[] = []
  for (const table of TABLES) {
    for (let from = 0; ; from += PAGE) {
      let q = supabase.from(table).select('*').order('updated_at').range(from, from + PAGE - 1)
      if (since) q = q.gt('updated_at', since)
      const { data, error } = await q
      if (error) throw error
      out.push(...(data as Row[]).map(row => ({ table, row })))
      if (data.length < PAGE) break
    }
  }
  return out
}

/** Rows of a shared workspace, paged by id: other people may change rows between two pages. */
async function fetchShared(workspaceId: string, cursor: SharedCursors[string] | undefined): Promise<SharedPull> {
  const full = !cursor?.since || !(Date.now() - cursor.seen < SHARED_FULL_MS)
  const changes: SharedPull['changes'] = []
  for (const table of SHARED_TABLES) {
    for (let last = ''; ;) {
      let q = supabase.from(table).select('*').eq('workspace_id', workspaceId).order('id').limit(PAGE)
      if (last) q = q.gt('id', last)
      q = full ? q.eq('deleted', false) : q.gt('updated_at', new Date(new Date(cursor!.since!).getTime() - PULL_OVERLAP_MS).toISOString())
      const { data, error } = await q
      if (error) throw error
      const rows = data as Row[]
      changes.push(...rows.map(row => ({ table, row })))
      if (rows.length < PAGE) break
      last = String(rows[rows.length - 1].id)
    }
  }
  return { id: workspaceId, full, changes }
}

/** Forgets pending uploads to workspaces this account can no longer reach. Returns the shared workspaces to read again in full. */
function dropLost(lost: Set<string>, names: Map<string, string>): string[] {
  const again: string[] = [], edits = new Map<string, number>()
  const isLost = (key: string) => { const [table, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)]; return isShared(table as Table) && lost.has(splitKey(id).workspaceId) }
  const { data } = useStore.getState()
  const kept = new Set([...data.tasks.map(t => ['shared_tasks', t] as const), ...data.notes.map(n => ['shared_notes', n] as const)]
    .filter(([, x]) => !lost.has(x.workspaceId ?? '')).map(([table, x]) => `${table}:${x.id}`))
  // An item being moved there was not deleted from its old place yet, so it comes back.
  for (const [key, target] of heldDeletes(Object.values(outbox))) if (isLost(target) && !isLost(key)) {
    const op = outbox[key]
    delete outbox[key]
    if (isShared(op.table)) again.push(splitKey(op.id).workspaceId)
  }
  for (const [key, op] of Object.entries(outbox)) if (isLost(key)) {
    const { workspaceId } = splitKey(op.id)
    // An item moved out is still here, in its new place, so nothing of it is lost.
    if (!op.deleted || !kept.has(`${op.table}:${splitKey(op.id).id}`)) edits.set(workspaceId, (edits.get(workspaceId) ?? 0) + 1)
    delete outbox[key]
  }
  saveOutbox()
  if (edits.size) useSync.setState(s => ({ lost: [...s.lost, ...[...edits].map(([id, n]) => ({ name: names.get(id) ?? '', edits: n }))] }))
  return again
}

/** Reads the caller's shared workspaces, without changing anything here. With `only`, reads the content of just those and of new ones. */
async function readShared(uid: string, only?: Set<string | null>) {
  const cursors = read<SharedCursors>(keys(uid).shared, {}), seen = Date.now()
  // The announced workspaces are read at the same time as the list; the policies refuse any that was lost.
  const early = new Map([...only ?? []].filter(id => id !== null).map(id => [id, fetchShared(id, cursors[id])]))
  for (const reading of early.values()) reading.catch(() => undefined)
  const { data: list, error } = await supabase.from('shared_workspaces').select('id, name, owner_id').eq('status', 'active').order('name').order('id')
  if (error) throw error
  const members = new Map<string, WorkspaceMember[]>()
  if (list.length) {
    const { data, error: membersError } = await supabase.rpc('list_shared_members')
    if (membersError) throw membersError
    for (const m of data as { workspace_id: string; user_id: string; name: string }[]) members.set(m.workspace_id, [...(members.get(m.workspace_id) ?? []), { id: m.user_id, name: m.name }])
  }
  const pulls: SharedPull[] = []
  for (const w of list) if (!only || early.has(w.id) || !cursors[w.id]) pulls.push(await (early.get(w.id) ?? fetchShared(w.id, cursors[w.id])))
  return { list, members, cursors, seen, pulls }
}

/** Applies private and shared changes together and then moves the cursors. `own` is null when only shared content was read. */
function applyAll(uid: string, own: { changes: { table: Table; row: Row }[]; since: string | null } | null, { list, members, cursors, seen, pulls }: Awaited<ReturnType<typeof readShared>>) {
  const { data } = useStore.getState()
  const current = new Set(list.map(w => String(w.id)))
  const lost = new Set([...data.workspaces.filter(w => w.shared).map(w => w.id), ...Object.keys(cursors)].filter(id => !current.has(id)))
  if (!list.length && !lost.size) {
    listen(uid, [], onAnnounced)
    if (own) applyPrivate(uid, own.changes, own.since)
    useSync.setState({ sharedAt: Date.now() })
    return
  }
  const again = lost.size ? dropLost(lost, new Map(data.workspaces.map(w => [w.id, w.name]))) : []
  const workspaces = [...data.workspaces.filter(w => !w.shared), ...list.map(w => ({ id: String(w.id), name: String(w.name), shared: { ownerId: String(w.owner_id), members: members.get(w.id) ?? [] } }))]
  const next = parseAppData(applySharedPull(data, workspaces, pulls, new Set(Object.keys(outbox)), own?.changes, uid))
  if (!next) throw new Error('invalid data')
  if (!sameContent(next, data)) useStore.getState().applyRemote(next, sameContent(withoutShared(next), withoutShared(data)))
  // Without room to save the document here, the next start needs these changes again.
  if (own && isCached()) write(keys(uid).pulled, latest(own.changes, own.since))
  // An item that left a shared workspace may be in the private rows now.
  if (!own && (next.tasks.length < data.tasks.length || next.notes.length < data.notes.length)) pullAgain = true
  // Private rows hidden behind shared ones with the same id show again.
  if (lost.size) forgetPrivate(uid)
  const kept = Object.entries(cursors).filter(([id]) => current.has(id))
  write(keys(uid).shared, Object.fromEntries([...kept, ...(isCached() ? pulls : []).map(p => [p.id, { since: latest(p.changes, p.full ? null : cursors[p.id].since), seen }])]))
  if (again.length) forgetShared(uid, again)
  useSync.setState({ sharedAt: Date.now() })
  listen(uid, [...current], onAnnounced, own !== null)
}

const latest = (changes: { row: Row }[], fallback: string | null) =>
  changes.reduce<string | null>((max, { row }) => { const t = String(row.updated_at ?? ''); return !max || t > max ? t : max }, fallback)

export function pull(): Promise<void> {
  // What is running may only read announced workspaces, so wait for the full pull that follows it.
  if (pulling) { pullAgain = true; return pulling.then(() => pulling ?? undefined) }
  // Reads everything, announced or not.
  announced.clear()
  pulling = runPull().finally(pullDone)
  return pulling
}
function pullDone() {
  pulling = null
  if (pullAgain) { pullAgain = false; void pull() } else if (announced.size) pullAnnounced()
}

/** The server announced a change to a shared workspace. Several at once are read together. */
function onAnnounced(workspaceId: string | null) {
  if (!userId) return
  announced.add(workspaceId)
  clearTimeout(liveTimer)
  liveTimer = window.setTimeout(pullAnnounced, LIVE_MS)
}
/** Reads only the announced workspaces, which is much faster than a full pull. */
function pullAnnounced() {
  if (!pulling && announced.size) pulling = runAnnounced().finally(pullDone)
}
async function runAnnounced() {
  const uid = userId, gen = generation
  if (!uid) return
  if (flushing) await flushing
  const uploadsBefore = uploads, only = announced
  announced = new Set()
  try {
    const shared = await readShared(uid, only)
    if (gen !== generation) return
    // Something was uploaded meanwhile, so what was read may be older: read it again.
    if (uploads !== uploadsBefore) { for (const id of only) announced.add(id); return }
    applyAll(uid, null, shared)
  } catch { /* the regular pull tries again and reports the problem */ }
}

/** Compares the rebuilt documents, not the rows received: positions are renumbered locally, so a gap on the server is not a change. */
const sameContent = (a: AppData, b: AppData) => JSON.stringify([toRows(a), a.workspaces]) === JSON.stringify([toRows(b), b.workspaces])

function applyPrivate(uid: string, changes: { table: Table; row: Row }[], since: string | null) {
  if (changes.length) {
    const { data } = useStore.getState()
    const next = parseAppData(fromRows(applyRemote(toRows(data), changes, new Set(Object.keys(outbox))), data, uid))
    if (next && !sameContent(next, data)) useStore.getState().applyRemote(next)
  }
  if (isCached()) write(keys(uid).pulled, latest(changes, since))
}

async function runPull() {
  const uid = userId, gen = generation
  if (!uid) return
  if (flushing) await flushing
  const uploadsBefore = uploads
  const since = read<string | null>(keys(uid).pulled, null)
  const from = since ? new Date(new Date(since).getTime() - PULL_OVERLAP_MS).toISOString() : null
  try {
    const changes = await fetchChanges(from)
    if (gen !== generation) return
    if (uploads !== uploadsBefore) { pullAgain = true; return }
    let shared: Awaited<ReturnType<typeof readShared>>
    try { shared = await readShared(uid) } catch (e) {
      // Private data doesn't wait for this, unless an item could have moved between the two.
      if (gen === generation && uploads === uploadsBefore && !useStore.getState().data.workspaces.some(w => w.shared)) applyPrivate(uid, changes, since)
      throw e
    }
    if (gen !== generation) return
    if (uploads !== uploadsBefore) { pullAgain = true; return }
    applyAll(uid, { changes, since }, shared)
    if (!Object.keys(outbox).length && !useSync.getState().rejected) useSync.setState({ status: 'synced', lastSync: new Date().toISOString() })
  } catch {
    useSync.setState({ status: navigator.onLine ? 'error' : 'offline' })
  }
}

/** Uploads what is waiting, then fetches what changed elsewhere. */
export const syncNow = () => flush().then(pull)
const sync = () => { void syncNow() }
const onFocus = () => sync()
const onOnline = () => { retryDelay = 5000; sync() }
// Phones rarely fire focus when an installed app returns from the background, and timers pause meanwhile.
const onVisible = () => { if (document.visibilityState === 'visible') sync() }

function startLoops() {
  addEventListener('focus', onFocus)
  addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', onVisible)
  pullTimer = window.setInterval(sync, PULL_INTERVAL_MS)
  sync()
}

export function stopSync() {
  removeEventListener('focus', onFocus)
  removeEventListener('online', onOnline)
  document.removeEventListener('visibilitychange', onVisible)
  clearInterval(pullTimer); clearTimeout(flushTimer); clearTimeout(retryTimer); clearTimeout(liveTimer)
  stopListening()
  announced.clear()
  generation++
  userId = null; outbox = {}
  setCommitListener(() => {})
  useStore.getState().hydrate(null, emptyData())
  useSync.setState({ status: 'idle', pending: 0, rejected: 0, lastSync: null, sharedAt: null, lost: [] })
}

function hasContent(d: AppData) {
  return d.ev.length > 0 || d.tasks.length > 0 || d.fin.length > 0 || d.days.length > 0 || d.reminders.length > 0 || !!d.name || !!d.photo || d.notes.some(n => n.text) || Object.values(d.taskNotes ?? {}).some(Boolean)
}
/** Keeps the pre-account data under another key so it is not offered again. */
function archiveLegacy() {
  const raw = readItem(LEGACY_KEY)
  if (raw === null) return
  writeItem(`${LEGACY_KEY}-migrated`, raw)
  removeItem(LEGACY_KEY)
}

export type LegacyChoice = 'cloud' | 'local' | 'merge'
export type StartResult = { kind: 'ready' } | { kind: 'choose'; resolve: (choice: LegacyChoice) => void }

function begin(id: string) {
  generation++
  userId = id
  removeItem(oldSharedKey(id))
  // The first account to open after the update is the one these choices were made in.
  for (const [from, to] of sortKeyMoves(id)) moveItem(from, to)
  setCommitListener((prev, next) => enqueue(diffRows(toRows(prev), toRows(next))))
  outbox = read<Record<string, QueuedOp>>(keys(id).outbox, {})
  seq = Math.max(0, ...Object.values(outbox).map(op => op.seq))
  useSync.setState({ status: 'idle', pending: Object.keys(outbox).length, rejected: read<QueuedOp[]>(keys(id).rejected, []).length })
}

/**
 * Loads the user's data. With a local cache the app opens immediately and syncs in the background.
 * Otherwise the account is downloaded (requires a connection); data saved on this computer before
 * accounts existed is uploaded when the account is empty, or the user chooses what to keep.
 */
export async function startSync(id: string): Promise<StartResult> {
  begin(id)
  const gen = generation
  const cached = readData(cacheKey(id))
  if (cached) {
    useStore.getState().hydrate(id, cached)
    startLoops()
    return { kind: 'ready' }
  }
  // Without a local copy there is nothing the old cursors could continue from.
  removeItem(keys(id).shared)
  const changes = await fetchChanges(null)
  if (gen !== generation) return { kind: 'ready' }
  write(keys(id).pulled, latest(changes, null))
  const cloudRows = applyRemote(emptyRows(), changes, new Set())
  const cloudEmpty = changes.every(c => c.row.deleted)
  const legacy = readData(LEGACY_KEY)
  const finish = (data: AppData, from: Rows) => {
    useStore.getState().hydrate(id, data)
    enqueue(diffRows(from, toRows(data)))
    startLoops()
  }
  if (cloudEmpty) {
    // A new account starts in the language the sign-in screen was shown in.
    finish(legacy ?? { ...emptyData(), language: deviceLanguage() }, emptyRows())
    archiveLegacy()
    return { kind: 'ready' }
  }
  const cloud = parseAppData(fromRows(cloudRows, emptyData()))
  // Starting empty instead would delete the whole account on the server.
  if (!cloud) throw new Error('invalid data')
  if (!legacy || !hasContent(legacy)) {
    finish(cloud, cloudRows)
    return { kind: 'ready' }
  }
  return {
    kind: 'choose',
    resolve: choice => {
      if (choice === 'cloud') finish(cloud, cloudRows)
      else if (choice === 'local') finish(legacy, cloudRows)
      else {
        // Union by id; when both sides have the same item the account's version is kept.
        const local = toRows(legacy), merged = emptyRows()
        for (const t of TABLES) merged[t] = { ...local[t], ...cloudRows[t] }
        finish(parseAppData(fromRows(merged, legacy)) ?? cloud, cloudRows)
      }
      archiveLegacy()
    },
  }
}
