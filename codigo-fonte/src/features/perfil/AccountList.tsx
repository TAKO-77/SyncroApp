import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { cacheKey, useStore } from '../../store/useStore'
import { addAccount, switchAccount, useAuth } from '../../store/useAuth'
import { ACCOUNTS_KEY, openSlot, readAccounts } from '../../lib/deviceAccounts'
import { MAX_ACCOUNTS, sessionKey } from '../../lib/accounts'
import { readItem, readJson } from '../../lib/storage'
import { pendingOps } from '../../lib/sync/engine'
import { useT } from '../../lib/i18n/useT'
import { Avatar } from './Avatar'

type Person = { name?: string; photo?: string }

/** The accounts signed in on this device: opens another one or adds one more. A dialog around it must stay open while `onBusy` says so. */
export function AccountList({ onBusy }: { onBusy?: (busy: boolean) => void }) {
  const { t } = useT()
  const { user } = useAuth()
  const { name, photo } = useStore(s => s.data)
  const read = () => readAccounts().filter(a => a.slot !== openSlot).map(a => ({
    ...a,
    person: readJson<Person | null>(cacheKey(a.id), null) ?? {},
    pending: pendingOps(a.id),
    signedIn: readItem(sessionKey(a.slot)) !== null,
  }))
  const [others, setOthers] = useState(read)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    // Another tab added or signed out an account.
    const onStorage = (e: StorageEvent) => { if (e.key === ACCOUNTS_KEY) setOthers(read()) }
    addEventListener('storage', onStorage)
    return () => removeEventListener('storage', onStorage)
  }, [])
  // Both reload the page, so getting an answer means it was not possible.
  const go = async (work: () => Promise<boolean>) => {
    setBusy(true); onBusy?.(true); setError('')
    if (!await work()) { setError(t('settings.accounts.notSaved')); setBusy(false); onBusy?.(false) }
  }
  const full = others.length + 1 >= MAX_ACCOUNTS
  return <div className="accounts">
    <ul>
      <li><div className="account-row" aria-current="true">
        <span className="account-photo"><Avatar person={{ name, photo }} /></span>
        <span className="account-text"><b>{name || user?.email}</b>{name && <small>{user?.email}</small>}</span>
        <span className="account-state">{t('settings.accounts.open')}</span>
      </div></li>
      {others.map(a => <li key={a.slot}><button type="button" className="account-row" disabled={busy} title={t('settings.accounts.switchTo', { email: a.email })} onClick={() => void go(() => switchAccount(a.slot))}>
        <span className="account-photo"><Avatar person={a.person} /></span>
        <span className="account-text"><b>{a.person.name || a.email}</b>{a.person.name && <small>{a.email}</small>}</span>
        <span className="account-state">{!a.signedIn ? t('settings.accounts.signInAgain') : a.pending ? t('settings.pending', { n: a.pending }) : t('settings.accounts.switch')}</span>
      </button></li>)}
    </ul>
    <button type="button" className="btn" disabled={busy || full} aria-describedby={full ? 'accounts-full' : undefined} onClick={() => void go(addAccount)}><Plus size={16} strokeWidth={2} aria-hidden="true" />{t('settings.accounts.add')}</button>
    {full && <p id="accounts-full" className="mu">{t('settings.accounts.full', { n: MAX_ACCOUNTS })}</p>}
    {others.length > 0 && <p className="mu">{t('settings.accounts.notifyNote')}</p>}
    {error && <p className="neg" role="alert">{error}</p>}
  </div>
}
