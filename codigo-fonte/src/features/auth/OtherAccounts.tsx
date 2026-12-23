import { useState } from 'react'
import { useT } from '../../lib/i18n/useT'
import { openSlot, readAccounts } from '../../lib/deviceAccounts'
import { switchAccount } from '../../store/useAuth'

/** Buttons to open this device's other accounts, for the screens where the open one can't be used. */
export function OtherAccounts({ disabled }: { disabled?: boolean }) {
  const { t } = useT()
  const [accounts] = useState(() => readAccounts().filter(a => a.slot !== openSlot))
  return <>{accounts.map(a => <button key={a.slot} type="button" className="btn ghost account-other" disabled={disabled} onClick={() => void switchAccount(a.slot)}><span>{t('auth.openAccount', { email: a.email })}</span></button>)}</>
}
