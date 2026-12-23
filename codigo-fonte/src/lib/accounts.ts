// The accounts signed in on this device. Each one has a slot, and each slot keeps its session under its
// own storage key, so opening one account never touches the session of another.

export const MAX_ACCOUNTS = 4

export interface DeviceAccount {
  slot: number
  id: string
  email: string
  /** When it was last opened, in milliseconds. */
  used: number
}

const isSlot = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_ACCOUNTS
const keyFor = (name: string, slot: number) => slot === 1 ? name : `${name}-${slot}`

/** Slot 1 keeps the key used before there were several accounts, so nobody has to sign in again. */
export const sessionKey = (slot: number) => keyFor('syncro-auth', slot)
/** Marks a password reset left half done in this slot. */
export const recoveringKey = (slot: number) => keyFor('syncro-recovering', slot)

/** Reads the saved list, leaving out anything invalid or repeated. */
export function parseAccounts(raw: string | null): DeviceAccount[] {
  let list: unknown
  try { list = JSON.parse(raw ?? '[]') } catch { return [] }
  if (!Array.isArray(list)) return []
  const out: DeviceAccount[] = []
  for (const a of list as (Partial<DeviceAccount> | null)[]) {
    if (!a || !isSlot(a.slot) || typeof a.id !== 'string' || !a.id) continue
    if (out.some(o => o.slot === a.slot || o.id === a.id)) continue
    out.push({ slot: a.slot, id: a.id, email: typeof a.email === 'string' ? a.email : '', used: Number.isFinite(a.used) ? a.used! : 0 })
  }
  return out
}

/** Puts the account in its slot. An account is only ever in one slot: `freed` are the others it was in. */
export function withAccount(accounts: DeviceAccount[], account: DeviceAccount): { accounts: DeviceAccount[]; freed: number[] } {
  return {
    accounts: [...accounts.filter(a => a.slot !== account.slot && a.id !== account.id), account].sort((a, b) => a.slot - b.slot),
    freed: accounts.filter(a => a.id === account.id && a.slot !== account.slot).map(a => a.slot),
  }
}
export const withoutSlot = (accounts: DeviceAccount[], slot: number) => accounts.filter(a => a.slot !== slot)

/** The most recently opened account, or null without any. */
export const latestAccount = (accounts: DeviceAccount[]) =>
  accounts.reduce<DeviceAccount | null>((best, a) => !best || a.used > best.used ? a : best, null)

/** The slot to open: the one this tab had, then the last one opened on the device, then the most recent. */
export function slotToOpen(accounts: DeviceAccount[], tab: string | null, device: string | null): number {
  for (const saved of [tab, device]) {
    const slot = Number(saved)
    if (accounts.some(a => a.slot === slot)) return slot
  }
  return latestAccount(accounts)?.slot ?? 1
}

/** The slot for one more account, or null when the device has them all. */
export function freeSlot(accounts: DeviceAccount[]): number | null {
  for (let slot = 1; slot <= MAX_ACCOUNTS; slot++) if (!accounts.some(a => a.slot === slot)) return slot
  return null
}
/** The slot an account is being added to in this tab, unless it was taken meanwhile. */
export function slotBeingAdded(accounts: DeviceAccount[], saved: string | null): number | null {
  const slot = Number(saved)
  return isSlot(slot) && !accounts.some(a => a.slot === slot) ? slot : null
}

/** The user inside a session saved by the Supabase client, which is there even when it cannot be refreshed. */
export function sessionUser(raw: string | null): { id: string; email: string } | null {
  try {
    const user = (JSON.parse(raw ?? 'null') as { user?: { id?: unknown; email?: unknown } } | null)?.user
    return typeof user?.id === 'string' && user.id ? { id: user.id, email: typeof user.email === 'string' ? user.email : '' } : null
  } catch { return null }
}
