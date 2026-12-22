import { createClient } from 'npm:@supabase/supabase-js@2.118.0'
import { ApplicationServer, importVapidKeys, PushMessageError, Urgency } from 'jsr:@negrel/webpush@0.5.0'
import { expirySeconds, isPushEndpoint, languageOf, localMinutes, noticeTarget, reminderAlertsAt, reminderText, remindersAt, sameSecret, sharedTasksByMember, type ReminderRow, type SharedTaskRow, type TaskRow } from './rules.ts'

// Called every minute by pg_cron (see the push_notifications migration). Sends each device the reminders now due.

const PAGE = 1000
const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10)

type Db = ReturnType<typeof createClient>

/**
 * Pending shared tasks with a time limit about now, and the members of their workspaces. `copies` are the shared
 * tasks with the id of a private task of the person who added them: an old version of the app left that task behind,
 * and the app hides it.
 */
async function readShared(db: Db, privateIds: string[]) {
  const tasks: SharedTaskRow[] = [], members = new Map<string, string[]>()
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from('shared_tasks').select('workspace_id, id, title, due, due_time, notify')
      .eq('done', false).eq('deleted', false).not('due_time', 'is', null).gte('due', day(-1)).lte('due', day(2))
      .order('workspace_id').order('id').range(from, from + PAGE - 1)
    if (error) throw error
    tasks.push(...data as SharedTaskRow[])
    if (data.length < PAGE) break
  }
  const copies: { workspace_id: string; id: string; created_by: string | null }[] = []
  // Shared ids only have these characters, and any other could make the address too long or invalid.
  privateIds = privateIds.filter(id => /^[A-Za-z0-9_-]{1,100}$/.test(id))
  for (let from = 0; from < privateIds.length; from += 100) {
    const { data, error } = await db.from('shared_tasks').select('workspace_id, id, created_by').eq('deleted', false).in('id', privateIds.slice(from, from + 100))
    if (error) throw error
    copies.push(...data as typeof copies)
  }
  // At most 8 members each, so a group never passes one page.
  const ids = [...new Set([...tasks, ...copies].map(t => t.workspace_id))]
  for (let from = 0; from < ids.length; from += 100) {
    const { data, error } = await db.from('shared_members').select('workspace_id, user_id').in('workspace_id', ids.slice(from, from + 100))
    if (error) throw error
    for (const m of data as { workspace_id: string; user_id: string }[]) members.set(m.workspace_id, [...(members.get(m.workspace_id) ?? []), m.user_id])
  }
  const hidden = new Set(copies.filter(c => c.created_by && members.get(c.workspace_id)?.includes(c.created_by)).map(c => `${c.created_by} ${c.id}`))
  return { tasks: sharedTasksByMember(tasks, members), hidden }
}

Deno.serve(async req => {
  const secret = Deno.env.get('CRON_SECRET')
  if (!secret || !sameSecret(req.headers.get('x-cron-secret') ?? '', secret)) return new Response('Forbidden', { status: 403 })

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const devices: { endpoint: string; user_id: string; p256dh: string; auth: string; time_zone: string }[] = []
  for (let last = ''; ;) {
    const query = db.from('push_subscriptions').select('endpoint, user_id, p256dh, auth, time_zone').order('endpoint').limit(PAGE)
    const { data, error } = await (last ? query.gt('endpoint', last) : query)
    if (error) return Response.json({ error: error.message }, { status: 500 })
    devices.push(...data)
    if (data.length < PAGE) break
    last = data[data.length - 1].endpoint
  }
  if (!devices.length) return Response.json({ devices: 0, sent: 0 })

  // Any time zone's "today" falls within a day of the UTC date.
  const tasks: (TaskRow & { user_id: string })[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error: taskError } = await db.from('tasks').select('id, user_id, title, due, due_time')
      .eq('done', false).eq('deleted', false).not('due_time', 'is', null).gte('due', day(-1)).lte('due', day(2))
      .order('user_id').order('id').range(from, from + PAGE - 1)
    if (taskError) return Response.json({ error: taskError.message }, { status: 500 })
    tasks.push(...data)
    if (data.length < PAGE) break
  }

  // A problem here must not stop everyone's own notifications; the next run tries again.
  const shared = await readShared(db, [...new Set(tasks.map(t => t.id))]).catch(err => { console.error('shared tasks failed', err); return { tasks: new Map<string, TaskRow[]>(), hidden: new Set<string>() } })

  // A week ahead for the earliest warning; repeating reminders started long ago, so their final day decides.
  const items: (ReminderRow & { user_id: string })[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error: reminderError } = await db.from('reminders').select('id, user_id, title, date, time, frequency, every_hours, lead_time, end_date, done_until')
      .eq('deleted', false).is('done_at', null).lte('date', day(9)).or(`date.gte.${day(-1)},end_date.gte.${day(-1)}`)
      .order('user_id').order('id').range(from, from + PAGE - 1)
    if (reminderError) return Response.json({ error: reminderError.message }, { status: 500 })
    items.push(...data)
    if (data.length < PAGE) break
  }
  const userIds = [...new Set(devices.map(d => d.user_id))]
  const profiles: { user_id: string; notify_tasks: boolean; language: string }[] = []
  for (let from = 0; from < userIds.length; from += 100) {
    const { data, error: profileError } = await db.from('profiles').select('user_id, notify_tasks, language').in('user_id', userIds.slice(from, from + 100))
    if (profileError) return Response.json({ error: profileError.message }, { status: 500 })
    profiles.push(...data)
  }
  const remindersOnly = new Set(profiles.filter(p => p.notify_tasks === false).map(p => p.user_id))
  const languages = new Map(profiles.map(p => [p.user_id, languageOf(p.language)]))

  const server = await ApplicationServer.new({
    contactInformation: 'https://app.getsyncro.workers.dev',
    vapidKeys: await importVapidKeys(JSON.parse(Deno.env.get('VAPID_KEYS')!)),
  })
  // A shared task somebody else added is hidden in the app when the person has a private one with its id.
  const own = new Set(tasks.filter(t => !shared.hidden.has(`${t.user_id} ${t.id}`)).map(t => `${t.user_id} ${t.id}`))
  const now = new Date()
  let sent = 0, failed = 0

  for (const device of devices) {
    if (!isPushEndpoint(device.endpoint)) { await db.from('push_subscriptions').delete().eq('endpoint', device.endpoint); continue }
    let local: number
    try { local = localMinutes(now, device.time_zone) } catch { failed++; continue }
    const due = [
      ...(remindersOnly.has(device.user_id) ? [] : remindersAt([...tasks.filter(t => t.user_id === device.user_id && !shared.hidden.has(`${t.user_id} ${t.id}`)), ...(shared.tasks.get(device.user_id) ?? []).filter(t => !own.has(`${device.user_id} ${t.id.split(':')[2]}`))], local)),
      ...reminderAlertsAt(items.filter(r => r.user_id === device.user_id), local),
    ]
    if (!due.length) continue

    // Claims them first, so an overlapping run cannot send the same reminder twice.
    const rows = due.map(r => ({ endpoint: device.endpoint, task_id: r.taskId, kind: r.kind, due: r.due, due_time: r.time }))
    const { data: claimed, error: claimError } = await db.from('reminders_sent')
      .upsert(rows, { onConflict: 'endpoint,task_id,kind,due,due_time', ignoreDuplicates: true })
      .select('task_id, kind')
    if (claimError) { failed++; continue }
    const fresh = due.filter(r => claimed.some(c => c.task_id === r.taskId && c.kind === r.kind))
    if (!fresh.length) continue

    try {
      await server.subscribe({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } })
        .pushTextMessage(JSON.stringify({ ...reminderText(fresh, languages.get(device.user_id)), open: noticeTarget(fresh) }), { ttl: expirySeconds(fresh), urgency: Urgency.High })
      sent += fresh.length
    } catch (err) {
      failed++
      const status = err instanceof PushMessageError ? err.response.status : 0
      if (status === 404 || status === 410) await db.from('push_subscriptions').delete().eq('endpoint', device.endpoint)
      // Otherwise releases the claims so the next run tries again.
      else for (const r of fresh) await db.from('reminders_sent').delete().match({ endpoint: device.endpoint, task_id: r.taskId, kind: r.kind, due: r.due, due_time: r.time })
      console.error('push failed', status || err)
    }
  }

  if (now.getUTCMinutes() === 0) await db.from('reminders_sent').delete().lt('sent_at', new Date(Date.now() - 7 * 864e5).toISOString())
  return Response.json({ devices: devices.length, sent, failed })
})
