import { latestAccount, parseAccounts, sessionKey, slotToOpen, withAccount, withoutSlot } from './accounts'
import { readItem, readTabItem, removeItem, removeTabItem, writeItem, writeJson, writeTabItem } from './storage'

// Which account this page has open. The slot is chosen once, when the page loads: changing account reloads
// the page, so a request started by one account can never leave with the session of another.

export const ACCOUNTS_KEY = 'syncro-accounts'
/** Kept per tab, so two tabs can have different accounts open, and per device for the next start. */
const OPEN_KEY = 'syncro-open-account'

export const readAccounts = () => parseAccounts(readItem(ACCOUNTS_KEY))
export const openSlot = slotToOpen(readAccounts(), readTabItem(OPEN_KEY), readItem(OPEN_KEY))

function setOpen(slot: number) {
  writeTabItem(OPEN_KEY, String(slot))
  writeItem(OPEN_KEY, String(slot))
}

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
