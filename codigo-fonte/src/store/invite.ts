import { create } from 'zustand'
import { parseInvite } from '../lib/invite'
import { readJson, removeItem, writeJson } from '../lib/storage'

// The "join a workspace" window. A code opened from a link is kept until the window is closed, because
// signing in or confirming a new account may come first and may reload the page.

const KEY = 'syncro-invite'
const KEEP_MS = 24 * 60 * 60 * 1000

/** `code` is null while the window is closed and empty when the person will type it. */
export const useInvite = create<{ code: string | null }>(() => ({ code: null }))
export const openInvite = (code = '') => useInvite.setState({ code })
export const closeInvite = () => { removeItem(KEY); useInvite.setState({ code: null }) }

/** Keeps the code on the device, so the window opens again after the page reloads into another account. */
export const keepInvite = (code: string) => { writeJson(KEY, { code, at: Date.now() }) }

function readLink() {
  if (!/convite=/i.test(location.hash)) return
  const code = parseInvite(location.hash)
  // The code must not stay in the address or in the history.
  try { history.replaceState(null, '', location.pathname + location.search) } catch { /* ignore */ }
  if (!code) return
  keepInvite(code)
  openInvite(code)
}

/** Reads the code from the link that opened the app, or one opened just before signing in. */
export function trackInvites() {
  const saved = readJson<{ code?: unknown; at?: unknown } | null>(KEY, null)
  if (saved) {
    if (typeof saved.code === 'string' && Date.now() - Number(saved.at) < KEEP_MS) openInvite(saved.code)
    else removeItem(KEY)
  }
  readLink()
  addEventListener('hashchange', readLink)
}
