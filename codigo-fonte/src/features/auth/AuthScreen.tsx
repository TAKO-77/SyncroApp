import { useState, type FormEvent } from 'react'
import { supabase } from '../../lib/supabase'
import { refreshPush } from '../../lib/push'
import { cancelAdding, endSession, setRecovering, signOut, switchAccount } from '../../store/useAuth'
import { confirmDialog } from '../../store/confirm'
import { isAdding, openAccount, openSlot, readAccounts } from '../../lib/deviceAccounts'
import { pendingOps } from '../../lib/sync/engine'
import { OtherAccounts } from './OtherAccounts'
import { LogoFilter } from '../../components/common'
import { useT } from '../../lib/i18n/useT'
import type { MessageKey, Translator } from '../../lib/i18n/translate'
const syncroLogo = new URL('../../assets/syncro-logo.png', import.meta.url).href

type Mode = 'signin' | 'signup' | 'confirm' | 'forgot' | 'reset'
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const CODE = /^\d{6,10}$/
const MIN_PASSWORD = 8

const MESSAGES: Record<string, MessageKey> = {
  invalid_credentials: 'auth.err.invalid_credentials',
  user_already_exists: 'auth.err.user_already_exists',
  weak_password: 'auth.err.weak_password',
  otp_expired: 'auth.err.otp_expired',
  over_email_send_rate_limit: 'auth.err.over_email_send_rate_limit',
  over_request_rate_limit: 'auth.err.over_request_rate_limit',
  same_password: 'auth.err.same_password',
}
function describe(t: Translator['t'], error: { code?: string; message: string; name?: string }) {
  if (error.code && MESSAGES[error.code]) return t(MESSAGES[error.code])
  if (error.name === 'AuthRetryableFetchError') return t('auth.err.network')
  return t('auth.err.generic')
}

function EyeIcon({ off }: { off: boolean }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
    {off && <path d="M3 3l18 18" />}
  </svg>
}

const TITLES: Record<Mode, MessageKey> = { signin: 'auth.title.signin', signup: 'auth.title.signup', confirm: 'auth.title.confirm', forgot: 'auth.title.forgot', reset: 'auth.title.reset' }
const SUBMIT: Record<Mode, MessageKey> = { signin: 'auth.submit.signin', signup: 'auth.submit.signup', confirm: 'auth.submit.confirm', forgot: 'auth.submit.forgot', reset: 'auth.submit.reset' }

export function AuthScreen() {
  const { t, tn } = useT()
  const [mode, setMode] = useState<Mode>('signin')
  const [adding] = useState(isAdding)
  // An account of this device whose session ended: only it can sign in here, so its unsent changes stay its own.
  const [returning] = useState(() => { const account = openAccount(); return account?.email ? account : null })
  const [email, setEmail] = useState(returning?.email ?? '')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  // The reset code was accepted (which signs in), but the new password is not saved yet.
  const [verified, setVerified] = useState(false)
  const go = (next: Mode, message = '') => {
    if (verified) {
      setVerified(false)
      // Leaving a half-finished reset: drop the session the code opened, so the old password is not silently kept.
      void endSession().finally(() => setRecovering(false))
    }
    setMode(next); setError(''); setInfo(message); setCode(''); setShowPassword(false); if (next !== 'signin' && next !== 'signup') setPassword('')
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const mail = email.trim().toLowerCase()
    if (mode !== 'reset' && !EMAIL.test(mail)) return setError(t('auth.err.email'))
    if ((mode === 'signin' || mode === 'signup' || mode === 'reset') && password.length < MIN_PASSWORD) return setError(t('auth.err.passwordLength', { n: MIN_PASSWORD }))
    if ((mode === 'confirm' || (mode === 'reset' && !verified)) && !CODE.test(code.trim())) return setError(t('auth.err.code'))
    const known = mode === 'reset' ? undefined : readAccounts().find(a => a.slot !== openSlot && a.email.toLowerCase() === mail)
    if (known) {
      if (await confirmDialog({ title: t('auth.known.title'), message: t('auth.known.text', { email: known.email }), confirmLabel: t('auth.known.open') })) void switchAccount(known.slot)
      return
    }
    setBusy(true); setError('')
    // Signing in replaces a reset left half done in another tab.
    if (mode !== 'reset' && mode !== 'forgot') setRecovering(false)
    try {
      if (mode === 'signin') {
        const { error } = await supabase.auth.signInWithPassword({ email: mail, password })
        if (error?.code === 'email_not_confirmed') {
          await supabase.auth.resend({ type: 'signup', email: mail })
          return go('confirm', t('auth.info.confirm'))
        }
        if (error) setError(describe(t, error))
      } else if (mode === 'signup') {
        const { data, error } = await supabase.auth.signUp({ email: mail, password })
        if (error) setError(describe(t, error))
        else if (!data.session) go('confirm', t('auth.info.codeSent', { email: mail }))
      } else if (mode === 'confirm') {
        const { error } = await supabase.auth.verifyOtp({ email: mail, token: code.trim(), type: 'email' })
        if (error) setError(describe(t, error))
      } else if (mode === 'forgot') {
        const { error } = await supabase.auth.resetPasswordForEmail(mail)
        if (error) setError(describe(t, error))
        else go('reset', t('auth.info.resetSent', { email: mail }))
      } else {
        if (!verified) {
          // Hold the sign-in screen first: a valid code signs in, and the app would replace this screen before the password is saved.
          setRecovering(true)
          let ok = false
          try {
            const { error } = await supabase.auth.verifyOtp({ email: mail, token: code.trim(), type: 'recovery' })
            if (error) return setError(describe(t, error))
            ok = true
          } finally { if (!ok) setRecovering(false) }
          setVerified(true)
        }
        const { data: updated, error: updateError } = await supabase.auth.updateUser({ password })
        if (updateError) setError(describe(t, updateError))
        else {
          // The password is saved: let the app in now; the clean-up below keeps running and must not hold it.
          setVerified(false)
          setRecovering(false)
          // A reset means the old password may be compromised: end the other sessions and drop every push subscription;
          // this device registers again right away. None of it may block the reset.
          try { await supabase.auth.signOut({ scope: 'others' }) } catch { /* ignore */ }
          try { if (updated.user) await supabase.from('push_subscriptions').delete().eq('user_id', updated.user.id) } catch { /* ignore */ }
          try { await refreshPush() } catch { /* ignore */ }
        }
      }
    } catch {
      setError(t('auth.err.network'))
    } finally { setBusy(false) }
  }

  const resend = async () => {
    setBusy(true); setError('')
    const mail = email.trim().toLowerCase()
    const { error } = mode === 'confirm' ? await supabase.auth.resend({ type: 'signup', email: mail }) : await supabase.auth.resetPasswordForEmail(mail)
    setBusy(false)
    if (error) setError(describe(t, error)); else setInfo(t('auth.info.resent'))
  }

  const removeAccount = async () => {
    const pending = returning ? pendingOps(returning.id) : 0
    if (pending && !await confirmDialog({ title: t('auth.remove.title'), message: tn('settings.signOutPending', pending), confirmLabel: t('auth.remove'), danger: true })) return
    setBusy(true)
    void signOut()
  }

  return <main className="auth">
    <LogoFilter />
    <form className="auth-card" onSubmit={submit} noValidate>
      <img className="auth-logo" src={syncroLogo} alt="Syncro" width={607} height={222} />
      <h2>{t(adding && mode === 'signin' ? 'auth.title.add' : TITLES[mode])}</h2>
      {returning && mode === 'signin' && !info && <p className="mu">{t('auth.returning')}</p>}
      {info && <p className="mu" role="status">{info}</p>}
      {mode !== 'reset' && <label>{t('auth.email')}<input type="email" value={email} autoComplete="email" required autoFocus={!returning} readOnly={!!returning} disabled={mode === 'confirm'} onChange={e => setEmail(e.target.value)} /></label>}
      {(mode === 'confirm' || (mode === 'reset' && !verified)) && <label>{t('auth.code')}<input value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={10} required autoFocus onChange={e => setCode(e.target.value.replace(/\D/g, ''))} /></label>}
      {(mode === 'signin' || mode === 'signup' || mode === 'reset') && <label>{t(mode === 'reset' ? 'auth.newPassword' : 'auth.password')}<span className="auth-password">
        <input type={showPassword ? 'text' : 'password'} value={password} autoFocus={!!returning && mode === 'signin'} minLength={MIN_PASSWORD} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} required onChange={e => setPassword(e.target.value)} />
        <button type="button" className="auth-eye" aria-label={t(showPassword ? 'auth.hidePassword' : 'auth.showPassword')} title={t(showPassword ? 'auth.hidePassword' : 'auth.showPassword')} aria-pressed={showPassword} onClick={() => setShowPassword(v => !v)}><EyeIcon off={showPassword} /></button>
      </span></label>}
      {error && <p className="auth-error" role="alert">{error}</p>}
      <button className="btn pri" type="submit" disabled={busy}>{busy ? t('auth.busy') : t(SUBMIT[mode])}</button>
      <div className="auth-links">
        {mode === 'signin' && <>{!returning && <button type="button" className="btn ghost" disabled={busy} onClick={() => go('signup')}>{t('auth.submit.signup')}</button>}<button type="button" className="btn ghost" disabled={busy} onClick={() => go('forgot')}>{t('auth.forgotLink')}</button></>}
        {mode === 'signup' && <button type="button" className="btn ghost" disabled={busy} onClick={() => go('signin')}>{t('auth.haveAccount')}</button>}
        {(mode === 'confirm' || (mode === 'reset' && !verified)) && <button type="button" className="btn ghost" disabled={busy} onClick={() => void resend()}>{t('auth.resend')}</button>}
        {mode !== 'signin' && mode !== 'signup' && <button type="button" className="btn ghost" disabled={busy} onClick={() => go('signin')}>{t('auth.back')}</button>}
        {returning && mode === 'signin' && <><button type="button" className="btn ghost" disabled={busy} onClick={() => void removeAccount()}>{t('auth.remove')}</button><OtherAccounts disabled={busy} /></>}
        {adding && <button type="button" className="btn ghost" disabled={busy} onClick={() => void cancelAdding()}>{t('auth.cancelAdd')}</button>}
      </div>
    </form>
  </main>
}
