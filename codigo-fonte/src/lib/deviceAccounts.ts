import { freeSlot, latestAccount, parseAccounts, recoveringKey, sessionKey, slotBeingAdded, slotToOpen, withAccount, withoutSlot } from './accounts'
import { readItem, readTabItem, removeItem, removeTabItem, writeItem, writeJson, writeTabItem } from './storage'

// Which account this page has open. The slot is chosen once, when the page loads: changing account reloads
// the page, so a request started by one account can never leave with the session of another.

export const ACCOUNTS_KEY = 'syncro-accounts'
/** Kept per tab, so two tabs can have different accounts open, and per device for the next start. */
const OPEN_KEY = 'syncro-open-account'
/** The empty slot this tab is adding an account to. Only per tab: closing the app halfway opens the previous account. */
const ADDING_KEY = 'syncro-adding-account'

export const readAccounts = () => parseAccounts(readItem(ACCOUNTS_KEY))
export const openSlot = slotBeingAdded(readAccounts(), readTabItem(ADDING_KEY)) ?? slotToOpen(readAccounts(), readTabItem(OPEN_KEY), readItem(OPEN_KEY))
/** Whether the sign-in screen is for one more account. */
export const isAdding = () => slotBeingAdded(readAccounts(), readTabItem(ADDING_KEY)) === openSlot
/** The account of the open slot, also when its session ended and it has to sign in again. */
export const openAccount = () => readAccounts().find(a => a.slot === openSlot) ?? null

/** Chooses the account the next load of the page opens. */
export function setOpen(slot: number) {
  removeTabItem(ADDING_KEY)
  writeTabItem(OPEN_KEY, String(slot))
  writeItem(OPEN_KEY, String(slot))
}

/** Makes the next load of the page ask for one more account. Returns false when there is no room for it. */
export function startAdding(): boolean {
  const slot = freeSlot(readAccounts())
  if (!slot) return false
  // Whatever an attempt that was not finished left there.
  removeItem(sessionKey(slot)); removeItem(recoveringKey(slot))
  writeTabItem(ADDING_KEY, String(slot))
  return true
}
/** The next load of the page opens the previous account again. */
export const stopAdding = () => removeTabItem(ADDING_KEY)

/** Records who is signed in on the open slot. */
export function recordAccount(user: { id: string; email: string }) {
  const { accounts, freed } = withAccount(readAccounts(), { ...user, slot: openSlot, used: Date.now() })
  writeJson(ACCOUNTS_KEY, accounts)
  setOpen(openSlot)
  // The same account was signed in twice: the newest session stays.
  for (const slot of freed) removeItem(sessionKey(slot))
}

/** Takes the open account off this device's list and leaves the most recent of the others to open next. */
export function forgetOpenAccount() {
  const rest = withoutSlot(readAccounts(), openSlot), next = latestAccount(rest)
  // Before the list: other tabs act on the list, and must find this ready.
  if (next) setOpen(next.slot); else { removeTabItem(OPEN_KEY); removeItem(OPEN_KEY) }
  writeJson(ACCOUNTS_KEY, rest)
}
