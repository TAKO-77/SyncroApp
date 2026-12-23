import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Modal } from '../../components/common'
import { confirmDialog } from '../../store/confirm'
import { useToast } from '../../store/toast'
import { useStore } from '../../store/useStore'
import { iso } from '../../lib/dates'
import { useT } from '../../lib/i18n/useT'
import { MEMBERS_MAX, formatInvite, inviteLink } from '../../lib/invite'
import { createInvite, currentInvite, leaveWorkspace, removeMember, renameWorkspace, revokeInvite, shareWorkspace, unshareWorkspace, type Invite } from '../../lib/sharing'
import type { TaskWorkspace } from '../../types'

/** Sharing of one workspace: members, invite code, name, leaving and stopping. */
export function WorkspaceWindow({ workspaceId, onClose, onMoved }: { workspaceId: string; onClose: () => void; /** The workspace got a new id. */ onMoved: (id: string) => void }) {
  const { t } = useT()
  const me = useStore(s => s.userId), current = useStore(s => s.data.workspaces).find(w => w.id === workspaceId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Raised to read the invite code again from the server.
  const [inviteReads, setInviteReads] = useState(0)
  const readInvite = () => setInviteReads(n => n + 1)
  // Sharing replaces the workspace, so the old one stays on screen until the new id arrives.
  const last = useRef(current)
  if (current) last.current = current
  const workspace = last.current
  useEffect(() => { if (!current && !busy) onClose() }, [current, busy])
  const run = async (work: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError('')
    try { await work() } catch (e) { setError(e instanceof Error ? e.message : t('espacos.error.failed')) } finally { setBusy(false) }
  }
  if (!workspace) return null
  const owner = workspace.shared?.ownerId === me
  const leave = async () => {
    if (await confirmDialog({ title: t('espacos.leave.title', { name: workspace.name }), message: t('espacos.leave.message'), confirmLabel: t('espacos.leave'), danger: true })) void run(async () => { await leaveWorkspace(workspace.id); onClose() })
  }
  const stop = async () => {
    if (await confirmDialog({ title: t('espacos.stop.title', { name: workspace.name }), message: t('espacos.stop.message'), confirmLabel: t('espacos.stop'), danger: true })) void run(async () => onMoved(await unshareWorkspace(workspace.id)))
  }
  return <Modal title={workspace.name} onClose={() => { if (!busy) onClose() }}>
    <div className="share" aria-busy={busy}>
      {!workspace.shared ? <p className="mu">{t('espacos.share.explain')}</p> : <>
        {owner && <Rename key={workspace.name} workspace={workspace} busy={busy} run={run} />}
        <Members workspace={workspace} me={me} owner={owner} busy={busy} run={run} onRemoved={readInvite} />
        {owner && <InviteCode workspace={workspace} busy={busy} run={run} reads={inviteReads} onChanged={readInvite} />}
      </>}
      {error && <small className="field-error" role="alert">{error}</small>}
      <div className="acts">
        {workspace.shared && <button type="button" className="btn dng" disabled={busy} onClick={() => void (owner ? stop() : leave())}>{t(owner ? 'espacos.stop' : 'espacos.leave')}</button>}
        <span className="sp" />
        <button type="button" className="btn" disabled={busy} onClick={onClose}>{t('espacos.close')}</button>
        {!workspace.shared && <button type="button" className="btn pri" disabled={busy} onClick={() => void run(async () => onMoved(await shareWorkspace(workspace.id)))}>{t(busy ? 'espacos.sharing' : 'espacos.share')}</button>}
      </div>
    </div>
  </Modal>
}

interface PartProps { workspace: TaskWorkspace; busy: boolean; run: (work: () => Promise<void>) => Promise<void> }

function Rename({ workspace, busy, run }: PartProps) {
  const { t } = useT()
  const [name, setName] = useState(workspace.name)
  const save = (e: FormEvent) => { e.preventDefault(); const next = name.trim(); if (next && next !== workspace.name) void run(() => renameWorkspace(workspace.id, next)) }
  return <form className="share-row" onSubmit={save}>
    <label>{t('espacos.name')}<input value={name} required maxLength={32} onChange={e => setName(e.target.value)} /></label>
    <button type="submit" className="btn" disabled={busy || !name.trim() || name.trim() === workspace.name}>{t('espacos.rename')}</button>
  </form>
}

function Members({ workspace, me, owner, busy, run, onRemoved }: PartProps & { me: string | null; owner: boolean; onRemoved: () => void }) {
  const { t } = useT()
  const members = workspace.shared!.members
  const remove = async (id: string, name: string) => {
    if (await confirmDialog({ title: t('espacos.remove.title', { name }), message: t('espacos.remove.message'), confirmLabel: t('espacos.remove'), danger: true })) void run(() => removeMember(workspace.id, id).finally(onRemoved))
  }
  return <section><h3>{t('espacos.members')} <span className="mu num">{members.length}/{MEMBERS_MAX}</span></h3>
    <ul className="share-members">{members.map(m => {
      const name = m.name || t('espacos.noName')
      return <li key={m.id}><span className="share-initial" aria-hidden="true">{(m.name.trim()[0] ?? '?').toUpperCase()}</span>
        <span className="share-name">{name}{m.id === me && <span className="mu"> {t('espacos.you')}</span>}</span>
        {m.id === workspace.shared!.ownerId ? <small className="mu">{t('espacos.owner')}</small>
          : owner && <button type="button" className="btn sm dng" disabled={busy} aria-label={t('espacos.remove.aria', { name })} onClick={() => void remove(m.id, name)}>{t('espacos.remove')}</button>}
      </li>
    })}</ul>
  </section>
}

function InviteCode({ workspace, busy, run, reads, onChanged }: PartProps & { reads: number; onChanged: () => void }) {
  const { t, shortDate } = useT()
  const showToast = useToast(s => s.show)
  const members = workspace.shared!.members.length, memberIds = workspace.shared!.members.map(m => m.id).join()
  // Undefined until the server answers, so nobody replaces a code they haven't seen yet.
  const [invite, setInvite] = useState<Invite | null>()
  const [error, setError] = useState('')
  // Removing someone cancels the code, and another device may have replaced it.
  useEffect(() => {
    let active = true
    setInvite(undefined); setError('')
    currentInvite(workspace.id).then(found => { if (active) setInvite(found) }, e => { if (active) setError(e instanceof Error ? e.message : t('espacos.error.failed')) })
    return () => { active = false }
  }, [workspace.id, memberIds, reads])
  const code = invite?.code
  const create = () => run(async () => { await createInvite(workspace.id); onChanged() })
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); showToast(t('espacos.copied')) } catch { showToast(t('espacos.copyFailed')) }
  }
  const full = members >= MEMBERS_MAX
  if (invite === undefined) return <section><h3>{t('espacos.invite')}</h3>
    {error ? <><small className="field-error" role="alert">{error}</small><div className="acts"><button type="button" className="btn" onClick={onChanged}>{t('auth.loadError.retry')}</button></div></> : <p className="mu" role="status">{t('espacos.wait')}</p>}
  </section>
  return <section><h3>{t('espacos.invite')}</h3>
    {code && <><output className="share-code">{formatInvite(code)}</output>
      <div className="acts"><button type="button" className="btn pri" onClick={() => void copy(inviteLink(code))}>{t('espacos.copyLink')}</button><button type="button" className="btn" onClick={() => void copy(formatInvite(code))}>{t('espacos.copyCode')}</button></div></>}
    <p className="mu">{full ? t('espacos.invite.full') : invite ? t(code ? 'espacos.invite.active' : 'espacos.invite.hidden', { date: shortDate(iso(new Date(invite.expires))) }) : t('espacos.invite.none')}</p>
    <div className="acts">
      {!full && !code && <button type="button" className="btn" disabled={busy} onClick={() => void create()}>{t(invite ? 'espacos.invite.another' : 'espacos.invite.create')}</button>}
      {invite && <button type="button" className="btn ghost" disabled={busy} onClick={() => void run(async () => { await revokeInvite(workspace.id); onChanged() })}>{t('espacos.invite.revoke')}</button>}
    </div>
  </section>
}
