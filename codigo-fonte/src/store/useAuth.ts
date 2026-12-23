import { create } from 'zustand'
import type { Session } from '@supabase/supabase-js'
import { supabase, supabaseConfigured } from '../lib/supabase'
import { cacheKey } from './useStore'
import { disablePush } from '../lib/push'
import { clearLocalCopy, pendingOps, rejectedOps, settle, stopSync } from '../lib/sync/engine'
import { readItem, readJson, removeItem, writeJson } from '../lib/storage'
import { parseAccounts, recoveringKey, sessionKey, sessionUser } from '../lib/accounts'
import { ACCOUNTS_KEY, forgetOpenAccount, openAccount, openSlot, readAccounts, recordAccount, setOpen, startAdding, stopAdding } from '../lib/deviceAccounts'

interface AuthUser { id: string; email: string }
interface AuthState {
  ready: boolean
  user: AuthUser | null
  /** True when the session could not be refreshed and the app runs from the local cache. */
  offline: boolean
  /** True while a password reset has verified its code but not yet saved the new password: the sign-in screen stays up. */
  recovering: boolean
  /** True while the open account is closing; the page reloads right after. */
  leaving: boolean
}

export const useAuth = create<AuthState>(() => ({ ready: !supabaseConfigured, user: null, offline: false, recovering: false, leaving: false }))

/** The key used before the device had a list of accounts. */
const OLD_LAST_USER_KEY = 'syncro-last-user'
const SESSION_KEY = sessionKey(openSlot)
/** Also kept on disk: a reset left half done must not open the app with the old password after a restart. */
const RECOVERING_KEY = recoveringKey(openSlot)
export function setRecovering(recovering: boolean) {
  if (recovering) writeJson(RECOVERING_KEY, true); else removeItem(RECOVERING_KEY)
  useAuth.setState({ recovering })
  const { user } = useAuth.getState()
  if (user) remember(user)
}

const toUser = (s: Session | null): AuthUser | null => s?.user ? { id: s.user.id, email: s.user.email ?? '' } : null

// The last account this page had open.
let pageUser: AuthUser | null = null
/** The session events repeat on every focus and refresh, so the list is only written when the account changes. */
function remember(user: AuthUser) {
  if (useAuth.getState().recovering) return
  const known = pageUser?.id === user.id && readAccounts().some(a => a.slot === openSlot && a.id === user.id && a.email === user.email)
  pageUser = user
  if (!known) recordAccount(user)
}
function savedUserWithCache(): AuthUser | null {
  const user = sessionUser(readItem(SESSION_KEY))
  return user && readItem(cacheKey(user.id)) ? user : null
}

/** Loads the page again, with the start-up logo on screen until it goes. */
function reload() {
  useAuth.setState({ leaving: true })
  location.reload()
}

const atMost = (ms: number, work: Promise<unknown>) => Promise.race([work, new Promise(resolve => setTimeout(resolve, ms))])

/**
 * Ends the open session on this device, even when the server can't be reached. Only give a time limit
 * when the page reloads next: a late answer would end a session started meanwhile.
 */
export async function endSession(ms?: number) {
  const ended = navigator.onLine ? supabase.auth.signOut({ scope: 'local' }).catch(() => undefined) : Promise.resolve()
  await (ms === undefined ? ended : atMost(ms, ended))
  // The client keeps the session when it is expired and can't be refreshed, and would open it again later.
  removeItem(SESSION_KEY)
  useAuth.setState({ user: null, offline: false })
}

let started = false
export function initAuth() {
  if (started || !supabaseConfigured) return
  started = true
  removeItem(OLD_LAST_USER_KEY)
  const interrupted = readJson<boolean>(RECOVERING_KEY, false)
  if (interrupted) useAuth.setState({ recovering: true })
  supabase.auth.onAuthStateChange((event, session) => {
    const { leaving, recovering } = useAuth.getState()
    if (event === 'INITIAL_SESSION' || leaving) return
    const user = toUser(session)
    // Another tab is resetting a password: its session is not for use until the new one is saved.
    if (user && !recovering && readJson<boolean>(RECOVERING_KEY, false)) return
    // Another account took this slot, here or in another tab: start clean, so nothing of the previous one is still running.
    if (user && pageUser && pageUser.id !== user.id && !recovering) { reload(); return }
    if (user) remember(user)
    useAuth.setState({ ready: true, user, offline: false })
  })
  addEventListener('storage', e => {
    const { user, leaving, recovering } = useAuth.getState()
    // Another tab took this slot during a password reset: the code's session is gone, so the reset can't go on.
    if (recovering && !leaving && e.key === RECOVERING_KEY && e.newValue === null) reload()
    if (leaving || recovering) return
    // Signed out in another tab.
    if (e.key === SESSION_KEY && e.newValue === null && user) useAuth.setState({ user: null, offline: false })
    if (e.key !== ACCOUNTS_KEY) return
    // This account was signed out, or signed in again on another slot.
    if (parseAccounts(e.oldValue).some(a => a.slot === openSlot) && !openAccount()) reload()
  })
  void open(interrupted)
}

const END_SESSION_WAIT_MS = 5000

async function open(interrupted: boolean) {
  // A reset interrupted after its code was accepted: end the session the code opened before reading it.
  if (interrupted) { await endSession(END_SESSION_WAIT_MS); removeItem(RECOVERING_KEY); reload(); return }
  // Without a connection the client keeps trying to refresh an expired session for a while; open the local copy meanwhile.
  const saved = navigator.onLine ? null : savedUserWithCache()
  if (saved) { remember(saved); useAuth.setState({ ready: true, user: saved, offline: true }) }
  const { data, error } = await supabase.auth.getSession()
  if (useAuth.getState().leaving) return
  const user = toUser(data.session)
  if (user) { remember(user); useAuth.setState({ ready: true, user, offline: false }); return }
  // The stored session could not be refreshed; keep working from the cache.
  const last = error ? savedUserWithCache() : null
  if (last) remember(last)
  useAuth.setState({ ready: true, user: last, offline: !!last })
}

const SIGN_OUT_WAIT_MS = 10000

/** Signs the open account out of this device and reloads into the most recent of the others, or the sign-in screen. */
export async function signOut() {
  const { user } = useAuth.getState()
  // Without a session it is an account that has to sign in again, being taken off the device.
  const id = user?.id ?? openAccount()?.id
  // Still signed in here, so queued changes can be sent first.
  await settle(SIGN_OUT_WAIT_MS)
  // While the session still allows it: this device must stop receiving this account's reminders.
  // With no session the server refuses, so the device is only kept for an account that can open and take it over.
  const others = readAccounts().filter(a => a.slot !== openSlot), ready = others.some(a => readItem(sessionKey(a.slot)) !== null)
  if (user || !ready) await atMost(SIGN_OUT_WAIT_MS, disablePush(ready).catch(() => undefined))
  useAuth.setState({ leaving: true })
  await endSession(END_SESSION_WAIT_MS)
  if (id) {
    const keep = pendingOps(id) > 0 || rejectedOps(id) > 0
    // Stop the engine first so a running pull or check cannot write the keys again.
    stopSync()
    if (!keep) clearLocalCopy(id)
  }
  forgetOpenAccount()
  location.reload()
}

const SWITCH_WAIT_MS = 3000

/** Closes the open account, keeping it signed in. Returns false when changes still to upload can't be kept on this device. */
async function close(): Promise<boolean> {
  if (useAuth.getState().leaving) return true
  if (!await settle(SWITCH_WAIT_MS)) return false
  useAuth.setState({ leaving: true })
  return true
}

/** Opens another account of this device by reloading the page. */
export async function switchAccount(slot: number): Promise<boolean> {
  if (!await close()) return false
  setOpen(slot)
  location.reload()
  return true
}

/** Reloads into the sign-in screen for one more account; the open one stays signed in. */
export async function addAccount(): Promise<boolean> {
  if (!await close()) return false
  startAdding()
  location.reload()
  return true
}

/** Leaves that screen and goes back to the account that was open. */
export async function cancelAdding() {
  useAuth.setState({ leaving: true })
  // A password reset may have opened a session already.
  if (readItem(SESSION_KEY)) await endSession(END_SESSION_WAIT_MS)
  removeItem(RECOVERING_KEY)
  stopAdding()
  location.reload()
}
