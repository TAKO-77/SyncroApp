import { useEffect, useState, type FormEvent } from 'react'
import { Modal } from '../../components/common'
import { useT } from '../../lib/i18n/useT'
import { formatInvite, parseInvite } from '../../lib/invite'
import { readAccounts } from '../../lib/deviceAccounts'
import { useAuth } from '../../store/useAuth'
import { keepInvite } from '../../store/invite'
import { AccountList } from '../perfil/AccountList'
import { joinWorkspace, previewInvite, type InvitePreview } from '../../lib/sharing'

/** Joins a shared workspace with a code. Shows which workspace it is and whose before joining. */
export function JoinWorkspace({ code, onClose, onJoined }: { code: string; onClose: () => void; onJoined: (workspaceId: string) => void }) {
  const { t } = useT()
  const email = useAuth(s => s.user?.email)
  const [several] = useState(() => readAccounts().length > 1)
  const [text, setText] = useState(code && formatInvite(code))
  const [found, setFound] = useState<(InvitePreview & { code: string }) | null>(null)
  const [switching, setSwitching] = useState(false)
  // Back from the accounts, the focus returns to the button that opened them.
  const [returned, setReturned] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await work() } catch (e) { setError(e instanceof Error ? e.message : t('espacos.error.failed')) } finally { setBusy(false) }
  }
  const look = (typed: string) => run(async () => {
    const parsed = parseInvite(typed)
    if (!parsed) throw new Error(t('espacos.error.format'))
    setFound({ ...await previewInvite(parsed), code: parsed })
  })
  // A code that came from a link is looked up right away.
  useEffect(() => { setFound(null); setText(code && formatInvite(code)); if (code) void look(code) }, [code])
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (!found) void look(text)
    else void run(async () => onJoined(await joinWorkspace(found.code)))
  }
  return <Modal title={t('espacos.join.title')} onClose={() => { if (!busy) onClose() }}>
    {switching ? <>
      <AccountList onBusy={setBusy} />
      <div className="acts"><span className="sp" /><button type="button" className="btn" autoFocus disabled={busy} onClick={() => { setSwitching(false); setReturned(true) }}>{t('auth.back')}</button></div>
    </> : <form className="share" onSubmit={submit}>
      {found ? <>
        <div className="share-found"><b>{found.workspace}</b><span className="mu">{t('espacos.join.owner', { name: found.owner || t('espacos.noName') })}</span></div>
        <p className="mu">{t(found.member ? 'espacos.join.already' : 'espacos.join.explain')}</p>
        {several && email && <p className="mu account-email">{t('espacos.join.as', { email })} <button type="button" className="link-btn" autoFocus={returned} disabled={busy} onClick={() => { keepInvite(found.code); setSwitching(true) }}>{t('perfil.switchAccount')}</button></p>}
      </> : <label>{t('espacos.join.code')}<input value={text} autoFocus required autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="ABCDE-FGHJK" aria-invalid={!!error} aria-describedby={error ? 'join-error' : undefined} onChange={e => { setText(e.target.value); setError('') }} /></label>}
      {error && <small id="join-error" className="field-error" role="alert">{error}</small>}
      <div className="acts">
        {found && <button type="button" className="btn ghost" disabled={busy} onClick={() => { setFound(null); setError('') }}>{t('espacos.join.otherCode')}</button>}
        <span className="sp" />
        <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button type="submit" className="btn pri" disabled={busy}>{t(busy ? 'espacos.wait' : !found ? 'espacos.join.continue' : found.member ? 'espacos.join.open' : 'espacos.join.enter')}</button>
      </div>
    </form>}
  </Modal>
}
