// Device storage. Private windows, blocked site data and a full quota make localStorage throw;
// the app then works without remembering, so every failure reads as "nothing saved".

export function readItem(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

/** Returns whether it was saved. */
export function writeItem(key: string, value: string): boolean {
  try { localStorage.setItem(key, value); return true } catch { return false }
}

export function removeItem(key: string) {
  try { localStorage.removeItem(key) } catch { /* nothing saved */ }
}

/** Renames a key; what is already under the new name stays. */
export function moveItem(from: string, to: string) {
  const value = readItem(from)
  if (value !== null && (readItem(to) !== null || writeItem(to, value))) removeItem(from)
}

/** The same, but only for this tab; it survives a reload. */
export function readTabItem(key: string): string | null {
  try { return sessionStorage.getItem(key) } catch { return null }
}
export function writeTabItem(key: string, value: string) {
  try { sessionStorage.setItem(key, value) } catch { /* the device's copy is used instead */ }
}
export function removeTabItem(key: string) {
  try { sessionStorage.removeItem(key) } catch { /* nothing saved */ }
}

export function readJson<T>(key: string, fallback: T): T {
  const raw = readItem(key)
  try { return raw ? JSON.parse(raw) as T : fallback } catch { return fallback }
}

/** Last time this account's reminders were checked on this device. */
export const remindersCheckedKey = (userId: string) => `syncro-reminders-checked:${userId}`

export const writeJson = (key: string, value: unknown) => writeItem(key, JSON.stringify(value))

/** An on/off preference that is on unless turned off. */
export const readFlag = (key: string) => readItem(key) !== 'false'
