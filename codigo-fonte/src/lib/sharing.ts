import { supabase } from './supabase'
import { useStore } from '../store/useStore'
import { useAuth } from '../store/useAuth'
import { pendingOps, syncNow } from './sync/engine'
import { completeSharedImages, copyImages, imagesIn, privateImages, removeAllImages, sharedImages } from './noteImages'
import { tr } from './i18n/useT'
import type { MessageKey } from './i18n/translate'

// What members and owners do with a shared workspace. The server checks every permission; these
// functions need a connection and throw an Error whose message can be shown.

const PROBLEMS: Record<string, MessageKey> = {
  invite_invalid: 'espacos.error.invite', workspace_full: 'espacos.error.full', too_many_workspaces: 'espacos.error.tooMany',
  not_owner: 'espacos.error.gone', workspace_missing: 'espacos.error.gone', workspace_closed: 'espacos.error.gone', private_limit: 'espacos.error.privateLimit',
  'row limit reached': 'espacos.error.tooBig', workspace_text_limit: 'espacos.error.tooBig',
}
const problem = (key: MessageKey) => new Error(tr().t(key))

async function call<T>(name: string, args: Record<string, string>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args)
  if (!error) return data as T
  const known = Object.keys(PROBLEMS).find(word => error.message.includes(word))
  throw problem(known ? PROBLEMS[known] : navigator.onLine ? 'espacos.error.failed' : 'espacos.error.offline')
}

/** Uploads what is waiting, because the server moves its own copy of the content. */
async function settled() {
  const { user, offline } = useAuth.getState()
  if (!user || offline || !navigator.onLine) throw problem('espacos.error.offline')
  // Something can be edited while the first upload runs.
  for (let i = 0; i < 3; i++) { await syncNow(); if (!pendingOps(user.id)) return }
  throw problem('espacos.error.pending')
}

/** Reads the server until this workspace is here, so the caller can open it. */
async function shown(workspaceId: string) {
  for (let i = 0; i < 3; i++) { await syncNow(); if (useStore.getState().data.workspaces.some(w => w.id === workspaceId)) return }
  throw problem('espacos.error.notShown')
}

/** Turns a private workspace into a shared one and returns its new id. Until the last step it stays private. */
export async function shareWorkspace(workspaceId: string): Promise<string> {
  await settled()
  const shared = await call<string>('begin_share', { p_source: workspaceId })
  const used = imagesIn(useStore.getState().data.notes.filter(n => n.workspaceId === workspaceId).map(n => n.text))
  try { await copyImages(privateImages(), sharedImages(shared), used) } catch { throw problem('espacos.error.images') }
  await call('finish_share', { p_workspace: shared })
  // Another device may have added an image meanwhile. If this fails, the clean-up at the next start does it.
  await completeSharedImages(shared).catch(() => undefined)
  await shown(shared)
  return shared
}

/** Gives the content back to the owner as a private workspace and returns its id. */
export async function unshareWorkspace(workspaceId: string): Promise<string> {
  await settled()
  try { await copyImages(sharedImages(workspaceId), privateImages()) } catch { throw problem('espacos.error.images') }
  const own = await call<string>('unshare_workspace', { p_workspace: workspaceId })
  // Not finishing here is fine: the next start continues.
  void tidyShared().catch(() => undefined)
  await shown(own)
  return own
}

// A workspace that started to be shared may still be copying its images on another device.
const ABANDONED_MS = 60 * 60 * 1000

/** Finishes what an interrupted share or unshare left on the server. */
export async function tidyShared() {
  const { user, offline } = useAuth.getState()
  if (!user || offline) return
  const { data, error } = await supabase.from('shared_workspaces').select('id, status, updated_at').eq('owner_id', user.id).neq('status', 'active')
  if (error) throw error
  for (const w of data) {
    const place = sharedImages(w.id)
    if (w.status === 'closed') await copyImages(place, privateImages())
    else if (Date.now() - new Date(w.updated_at).getTime() < ABANDONED_MS) continue
    await removeAllImages(place)
    await call('discard_shared_workspace', { p_workspace: w.id })
  }
}

export async function renameWorkspace(workspaceId: string, name: string) {
  await call('rename_shared_workspace', { p_workspace: workspaceId, p_name: name })
  await syncNow()
}

/** `code` is null for a code created before the server kept it. */
export interface Invite { code: string | null; expires: string }
export async function createInvite(workspaceId: string): Promise<Invite> {
  const [row] = await call<{ code: string; expires_at: string }[]>('create_invite', { p_workspace: workspaceId })
  return { code: row.code, expires: row.expires_at }
}
export const revokeInvite = (workspaceId: string) => call<void>('revoke_invite', { p_workspace: workspaceId })

/** The current code, or null without one. Only the owner can read it. */
export async function currentInvite(workspaceId: string): Promise<Invite | null> {
  const { data, error } = await supabase.from('shared_invites').select('code, expires_at').eq('workspace_id', workspaceId).maybeSingle()
  if (error) throw problem(navigator.onLine ? 'espacos.error.failed' : 'espacos.error.offline')
  return data && new Date(data.expires_at).getTime() > Date.now() ? { code: data.code, expires: data.expires_at } : null
}

export interface InvitePreview { workspace: string; owner: string; member: boolean }
export async function previewInvite(code: string): Promise<InvitePreview> {
  const [row] = await call<{ workspace_name: string; owner_name: string; already_member: boolean }[]>('preview_invite', { p_code: code })
  if (!row) throw problem('espacos.error.invite')
  return { workspace: row.workspace_name, owner: row.owner_name, member: row.already_member }
}

/** Joins with a code and returns the workspace id. */
export async function joinWorkspace(code: string): Promise<string> {
  const id = await call<string>('join_workspace', { p_code: code })
  await shown(id)
  return id
}

export async function leaveWorkspace(workspaceId: string) {
  await settled()
  await call('leave_workspace', { p_workspace: workspaceId })
  await syncNow()
}

export async function removeMember(workspaceId: string, userId: string) {
  await call('remove_member', { p_workspace: workspaceId, p_user: userId })
  await syncNow()
}
