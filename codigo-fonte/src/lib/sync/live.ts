import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase } from '../supabase'

// Live updates of shared workspaces. The server only announces that something changed; the sync
// engine then reads the rows. Accounts without shared workspaces open no connection.

type OnChange = (workspaceId: string | null) => void
const channels = new Map<string, RealtimeChannel>()
let wanted = new Set<string>()
// One step at a time: a channel must finish leaving before the same one is opened again.
let work = Promise.resolve()

function open(topic: string, onChange: OnChange) {
  const workspaceId = topic.startsWith('workspace:') ? topic.slice('workspace:'.length) : null
  const channel = supabase.channel(topic, { config: { private: true } })
  channels.set(topic, channel)
  channel.on('broadcast', { event: 'changed' }, () => onChange(workspaceId))
    // Also after a lost connection comes back: whatever was announced meanwhile was missed.
    .subscribe(status => {
      if (status === 'SUBSCRIBED') onChange(workspaceId)
      // Closed by the server (an expired session after sleep, for example), which is never retried by the client.
      else if (status === 'CLOSED' && channels.get(topic) === channel) channels.delete(topic)
    })
}

async function settle(onChange: OnChange) {
  for (const [topic, channel] of [...channels]) if (!wanted.has(topic)) {
    channels.delete(topic)
    await supabase.removeChannel(channel)
  }
  const missing = [...wanted].filter(topic => !channels.has(topic))
  if (!missing.length) return
  // Private channels are joined with the user's token.
  await supabase.realtime.setAuth()
  for (const topic of missing) if (wanted.has(topic)) open(topic, onChange)
}

/**
 * Listens to these workspaces and to the user's own channel, which announces joining and removal.
 * `reopen` also opens channels that closed. Only the regular pull asks for it: opening a channel
 * leads to a read, so a channel closed right after joining would otherwise go round without a pause.
 */
export function listen(userId: string, workspaceIds: string[], onChange: OnChange, reopen = false) {
  const next = new Set(workspaceIds.length ? [`user:${userId}`, ...workspaceIds.map(id => `workspace:${id}`)] : [])
  if (next.size === wanted.size && [...next].every(topic => wanted.has(topic) && (!reopen || channels.has(topic)))) return
  wanted = next
  // The regular pull still runs every minute, so a failure here only makes updates slower.
  work = work.then(() => settle(onChange)).catch(() => undefined)
}

export const stopListening = () => listen('', [], () => undefined)
