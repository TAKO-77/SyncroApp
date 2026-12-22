import type { AppData, Task, TaskWorkspace } from '../types'

// Who is notified of a task's time limit in a shared workspace. `Task.notify` lists the members chosen;
// without it everyone is notified, including people who join later. The server has the same rule in
// send-reminders/rules.ts, and a test compares them.

/** The members chosen who are still in the workspace; all of them when none is left or none was chosen. */
export function notifiedMembers(notify: string[] | undefined, members: string[]): string[] {
  const chosen = members.filter(id => notify?.includes(id))
  return chosen.length ? chosen : members
}

/** The choice after ticking or unticking one member. Everyone ticked means no list, and one always stays. */
export function toggleNotified(notify: string[] | undefined, members: string[], id: string): string[] | undefined {
  const now = notifiedMembers(notify, members)
  const next = members.filter(m => (m === id) !== now.includes(m))
  if (!next.length) return now.length === members.length ? undefined : now
  return next.length === members.length ? undefined : next
}

const memberIds = (w: TaskWorkspace) => w.shared!.members.map(m => m.id)

/** The tasks whose time limit notifies this person: all the private ones, and the shared ones that include them. */
export function tasksNotifying(d: Pick<AppData, 'tasks' | 'workspaces'>, userId: string): Task[] {
  const shared = new Map(d.workspaces.filter(w => w.shared).map(w => [w.id, memberIds(w)]))
  return d.tasks.filter(t => {
    const members = shared.get(t.workspaceId ?? '')
    return !members || notifiedMembers(t.notify, members).includes(userId)
  })
}
