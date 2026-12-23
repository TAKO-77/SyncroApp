import type { AppData, Task } from '../types'
import { addDays, addMonths } from './dates.ts'
import { isBirthday } from './specialDays.ts'
import { mainTaskFinder } from './subtasks.ts'
import { sharedIds } from './sync/shared.ts'

const TASK_DAYS = 2
const EVENT_MONTHS = 2

/**
 * Deletes tasks and reminders completed TASK_DAYS or more days ago and one-off events more than EVENT_MONTHS in the past.
 * Special days leave as long after their last day, except birthdays and those that repeat every year.
 * Completed tasks without a date (from before dates were recorded) start counting today.
 * Subtasks leave with their main task, which waits while it has a pending subtask.
 * Shared workspaces are left alone unless `shared` is set: only fresh data shows that nobody reopened a task.
 * Mutates `d` and returns whether anything changed.
 */
export function purgeExpired(d: AppData, today: string, shared = false): boolean {
  let changed = false
  const skipped = shared ? new Set<string>() : sharedIds(d), own = (t: Task) => !skipped.has(t.workspaceId ?? '')
  for (const t of d.tasks) if (own(t) && t.d && !t.doneAt) { t.doneAt = today; changed = true }
  const taskCutoff = addDays(today, -TASK_DAYS), eventCutoff = addMonths(today, -EVENT_MONTHS)
  const mainOf = mainTaskFinder(d.tasks)
  const waiting = new Set(d.tasks.filter(t => !t.d).map(t => mainOf(t)?.id))
  const expired = new Set(d.tasks.filter(t => own(t) && t.d && t.doneAt && t.doneAt <= taskCutoff && !mainOf(t) && !waiting.has(t.id)).map(t => t.id))
  const tasks = d.tasks.filter(t => !expired.has(t.id) && !expired.has(mainOf(t)?.id ?? ''))
  const ev = d.ev.filter(e => e.rep !== 'none' || e.date >= eventCutoff)
  if (tasks.length !== d.tasks.length) { d.tasks = tasks; changed = true }
  if (ev.length !== d.ev.length) { d.ev = ev; changed = true }
  const birthdays = new Set(['aniv', ...d.dayCats.filter(isBirthday).map(c => c.id)])
  const days = d.days.filter(x => x.y || birthdays.has(x.ty) || (x.e > x.s ? x.e : x.s) >= eventCutoff)
  if (days.length !== d.days.length) { d.days = days; changed = true }
  const reminders = d.reminders.filter(r => !r.doneAt || r.doneAt > taskCutoff)
  if (reminders.length !== d.reminders.length) { d.reminders = reminders; changed = true }
  return changed
}
