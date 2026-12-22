import { useEffect, useState } from 'react'
import { Bell, CalendarDays, CalendarClock, House, ListTodo, Wallet, UserRound, PanelLeft, Plus, Settings } from 'lucide-react'
import { Inicio, TodaySummary } from './features/inicio/Inicio'
import { dow, iso, todayIso } from './lib/dates'
import { useT } from './lib/i18n/useT'
import type { MessageKey } from './lib/i18n/translate'
import { Agenda, type AgendaView } from './features/agenda/Agenda'
import { Calendario } from './features/calendario/Calendario'
import { Tarefas } from './features/tarefas/Tarefas'
import { Lembretes } from './features/lembretes/Lembretes'
import { Financas } from './features/financas/Financas'
import { Perfil } from './features/perfil/Perfil'
import { Definicoes } from './features/perfil/Definicoes'
import { Foco } from './features/foco/Foco'
import { ProfileButton } from './features/perfil/ProfileButton'
import { QuickAdd } from './components/QuickAdd'
import { Toast } from './components/Toast'
import { useStore } from './store/useStore'
import { LogoFilter, useIsPhone, useNow, useArrowScroll } from './components/common'
import { SwipePager } from './components/SwipePager'
import { cleanUpNoteImages } from './lib/noteImages'
import { tidyShared } from './lib/sharing'
import { confirmDialog, useConfirm } from './store/confirm'
import { closeInvite, useInvite } from './store/invite'
import { JoinWorkspace } from './features/tarefas/JoinWorkspace'
import { purgeExpired } from './lib/cleanup'
import { useSync } from './lib/sync/engine'
import { desktop } from './lib/desktop'
import { noticeSection, startReminders } from './lib/notifications'
import { refreshPush, takeOpenRequest } from './lib/push'
import { Glider } from './components/Glider'
import { RevealText } from './components/RevealText'
const syncroSymbol = new URL('./assets/syncro-symbol.png', import.meta.url).href
const syncroLogo = new URL('./assets/syncro-logo.png', import.meta.url).href

const SECTIONS = [{ id: 'inicio', label: 'app.nav.inicio', icon: House }, { id: 'agenda', label: 'app.nav.agenda', icon: CalendarClock }, { id: 'calendario', label: 'app.nav.calendario', icon: CalendarDays }, { id: 'tarefas', label: 'app.nav.tarefas', icon: ListTodo }, { id: 'lembretes', label: 'app.nav.lembretes', icon: Bell }, { id: 'financas', label: 'app.nav.financas', icon: Wallet }, { id: 'perfil', label: 'app.nav.perfil', icon: UserRound }, { id: 'definicoes', label: 'app.nav.definicoes', icon: Settings }] as const satisfies readonly { id: string; label: MessageKey; icon: unknown }[]
type Id = typeof SECTIONS[number]['id']

// Completed tasks of shared workspaces are only cleaned up right after reading them from the server.
const SHARED_FRESH_MS = 5 * 60 * 1000

export default function App() {
  const { t, tn, locale, days, shortDate } = useT()
  const [sec, setSec] = useState<Id>(() => takeOpenRequest() ?? 'inicio')
  const [anchor, setAnchor] = useState(todayIso())
  const [agendaView, setAgendaView] = useState<AgendaView>('week')
  const [workspaceId, setWorkspaceId] = useState('geral')
  const [qa, setQa] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const { data, sidebarAutoOpen, focusTimer } = useStore()
  const phone = useIsPhone()
  const schedule = sec === 'agenda' || sec === 'calendario'
  const taskGroup = sec === 'tarefas' || sec === 'lembretes'
  // On phones Agenda and Calendário share one bottom-bar item and switch inside the page, and so do Tarefas and Lembretes.
  const navSections = SECTIONS.filter(s => s.id !== 'definicoes' && s.id !== 'perfil' && !(phone && (s.id === 'calendario' || s.id === 'lembretes')))
  const isCurrent = (id: Id) => sec === id || (phone && ((id === 'agenda' && schedule) || (id === 'tarefas' && taskGroup)))
  useEffect(() => { setSidebarOpen(false) }, [sidebarAutoOpen])
  const sharedReady = useSync(s => s.sharedAt !== null)
  useEffect(() => {
    const purge = () => {
      const fresh = Date.now() - (useSync.getState().sharedAt ?? 0) < SHARED_FRESH_MS
      const { data: current, update: commit } = useStore.getState(), today = todayIso()
      if (purgeExpired(structuredClone(current), today, fresh)) commit(d => { purgeExpired(d, today, fresh) })
    }
    purge()
    const timer = setInterval(purge, 60 * 60 * 1000)
    return () => clearInterval(timer)
  }, [sharedReady])
  useEffect(() => {
    // Once per session, after start-up sync has had time to run.
    const timer = setTimeout(() => { void tidyShared().catch(() => undefined).then(cleanUpNoteImages).catch(() => undefined) }, 15000)
    return () => clearTimeout(timer)
  }, [])
  const invite = useInvite(s => s.code)
  const lost = useSync(s => s.lost), asking = useConfirm(s => s.request !== null)
  useEffect(() => {
    // A second question would cancel the one on screen, so this waits; several are shown one at a time.
    if (!lost.length || asking) return
    const [first, ...others] = lost
    useSync.setState({ lost: others })
    void confirmDialog({ title: t('espacos.lost.title', { name: first.name }), message: tn('espacos.lost.edits', first.edits), confirmLabel: t('espacos.lost.ok'), notice: true })
  }, [lost, asking])
  useEffect(startReminders, [])
  useEffect(() => { void refreshPush() }, [])
  useEffect(() => {
    // Clicking a notification opens its tab; the message comes from the Windows host or the service worker.
    const source = desktop ?? ('serviceWorker' in navigator ? navigator.serviceWorker : null)
    if (!source) return
    const onMessage = (event: Event) => {
      const type = ((event as MessageEvent).data as { type?: string } | null)?.type
      if (type === 'syncro:open-reminders') setSec('lembretes')
      else if (type === 'syncro:open-tasks') setSec(noticeSection())
    }
    source.addEventListener('message', onMessage)
    return () => source.removeEventListener('message', onMessage)
  }, [])
  useArrowScroll()
  const now = useNow(10000), h = now.getHours()
  const g = t(h < 6 ? 'app.greet.night' : h < 13 ? 'app.greet.morning' : h < 20 ? 'app.greet.afternoon' : 'app.greet.evening')
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const typing = /INPUT|SELECT|TEXTAREA/.test((document.activeElement?.tagName) ?? '')
      if ((e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) { e.preventDefault(); setQa(true); return }
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && !qa && '12345678'.includes(e.key) && e.key) setSec(SECTIONS[+e.key - 1].id)
    }
    addEventListener('keydown', k); return () => removeEventListener('keydown', k)
  }, [qa])
  const agendaPage = <Agenda anchor={anchor} setAnchor={setAnchor} view={agendaView} setView={setAgendaView} />
  const calendarPage = <Calendario onOpenDay={ds => { setAnchor(ds); setSec('agenda') }} />
  const tasksPage = <Tarefas workspaceId={workspaceId} setWorkspaceId={setWorkspaceId} />
  return <div className={`app${sidebarOpen ? ' sidebar-open' : ''}${schedule ? ' schedule-layout' : ''}`}>
    <LogoFilter />
    <aside id="sidebar" className="sb" onMouseEnter={() => { if (sidebarAutoOpen) setSidebarOpen(true) }} onMouseLeave={() => { if (sidebarAutoOpen) setSidebarOpen(false) }} onFocus={() => { if (sidebarAutoOpen) setSidebarOpen(true) }} onBlur={e => { if (sidebarAutoOpen && !e.currentTarget.contains(e.relatedTarget as Node | null)) setSidebarOpen(false) }}>
      {!sidebarAutoOpen && <button className="sidebar-toggle" type="button" aria-label={t(sidebarOpen ? 'app.sidebar.close' : 'app.sidebar.open')} title={t(sidebarOpen ? 'app.sidebar.close' : 'app.sidebar.open')} aria-expanded={sidebarOpen} aria-controls="sidebar" onClick={() => setSidebarOpen(open => !open)}><PanelLeft size={20} strokeWidth={1.5} aria-hidden="true" /></button>}
      <div className="brand"><img src={syncroSymbol} alt="Syncro" width={162} height={178} /><span aria-hidden="true">SYNCRO</span></div>
      <nav className="nav">{navSections.map(s => <button key={s.id} title={t(s.label)} aria-label={t(s.label)} aria-current={isCurrent(s.id) ? 'page' : undefined} onClick={() => setSec(s.id)}><s.icon size={20} strokeWidth={1.5} aria-hidden="true" /><span>{t(s.label)}</span></button>)}<Glider /></nav>
      {focusTimer && <Foco />}
      <nav className="nav settings-nav" aria-label={t('app.nav.definicoes')}><button title={t('app.nav.definicoes')} aria-label={t('app.nav.definicoes')} aria-current={sec === 'definicoes' ? 'page' : undefined} onClick={() => setSec('definicoes')}><Settings size={20} strokeWidth={1.5} aria-hidden="true" /><span>{t('app.nav.definicoes')}</span></button></nav>
    </aside>
    <main>
      <div className="mobile-brand"><img src={syncroLogo} alt="Syncro" width={607} height={222} /></div>
      <div className={'top' + (sec === 'inicio' ? ' hero' : '')}><div>{sec === 'inicio' && <><div className="hello"><RevealText text={g + (data.name ? ', ' : '.')} />{data.name && <span className="nm"><RevealText text={data.name} from={g.length + 2} /></span>}</div><TodaySummary /></>}</div>
        <div className="top-actions"><button type="button" className="date-pill" title={`${now.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · ${t('app.openCalendar')}`} onClick={() => setSec('calendario')}>
          <span>{days[dow(now)]}, {shortDate(iso(now))}</span><span className="mu num">{now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</span><span className="date-pill-ic"><CalendarDays size={16} strokeWidth={1.5} aria-hidden="true" /></span></button>
          <button className="btn pri" onClick={() => setQa(true)} title={t('app.quickAddHint')}><Plus size={16} strokeWidth={2} aria-hidden="true" />{t('app.quickAdd')}</button><ProfileButton active={sec === 'perfil'} onClick={() => setSec('perfil')} /></div></div>
      {phone && schedule && <div className="seg schedule-switch"><button aria-pressed={sec === 'agenda'} onClick={() => setSec('agenda')}>{t('app.nav.agenda')}</button><button aria-pressed={sec === 'calendario'} onClick={() => setSec('calendario')}>{t('app.nav.calendario')}</button><Glider /></div>}
      {phone && taskGroup && <div className="seg schedule-switch"><button aria-pressed={sec === 'tarefas'} onClick={() => setSec('tarefas')}>{t('app.nav.tarefas')}</button><button aria-pressed={sec === 'lembretes'} onClick={() => setSec('lembretes')}>{t('app.nav.lembretes')}</button><Glider /></div>}
      {sec === 'inicio' && <Inicio go={setSec} />}
      {phone && schedule ? <SwipePager page={sec === 'agenda' ? 0 : 1} onChange={p => setSec(p ? 'calendario' : 'agenda')} pages={[agendaPage, calendarPage]} /> : <>
        {sec === 'agenda' && agendaPage}
        {sec === 'calendario' && calendarPage}
      </>}
      {phone && taskGroup ? <SwipePager page={sec === 'tarefas' ? 0 : 1} onChange={p => setSec(p ? 'lembretes' : 'tarefas')} pages={[tasksPage, <Lembretes />]} /> : <>
        {sec === 'tarefas' && tasksPage}
        {sec === 'lembretes' && <Lembretes />}
      </>}
      {sec === 'financas' && <Financas />}
      {sec === 'perfil' && <Perfil />}
      {sec === 'definicoes' && <Definicoes />}
    </main>
    {sec !== 'agenda' && sec !== 'perfil' && sec !== 'definicoes' && <button type="button" className="fab" aria-label={t('app.quickAdd')} title={t('app.quickAdd')} onClick={() => setQa(true)}><Plus size={24} strokeWidth={2} aria-hidden="true" /></button>}
    {qa && <QuickAdd onClose={() => setQa(false)} onEvent={ds => { setAnchor(ds); setSec('agenda') }} />}
    {invite !== null && <JoinWorkspace code={invite} onClose={closeInvite} onJoined={id => { closeInvite(); setWorkspaceId(id); setSec('tarefas') }} />}
    <Toast />
  </div>
}
