import { PALETTE } from './palette.ts'
import { addDays, shortDate, todayIso } from './dates.ts'
import { dueKey, isOverdue } from './taskDue.ts'
import { translator } from './i18n/translate.ts'
import type { Language } from './i18n/languages.ts'
import type { Effort, Priority, Task } from '../types'

// Task rules, labels and colours shared by Tarefas, Início, Quick add and the subtask editor.

/** Most urgent first. */
export const PRIORITIES: Priority[] = ['urgente', 'alta', 'media', 'baixa']
export const PC: Record<Priority, string> = { urgente: PALETTE.error, alta: PALETTE.clay, media: PALETTE.gold, baixa: PALETTE.sage }
/** Priority name in a language. */
export const priorityLabel = (p: Priority, lang: Language = 'pt-PT') => translator(lang).t(`tarefas.priority.${p}`)
/** Effort name and its time hint in a language. */
export const effortLabel = (e: Effort, lang: Language = 'pt-PT') => translator(lang).t(`tarefas.effort.${e}`)
export const effortHint = (e: Effort, lang: Language = 'pt-PT') => translator(lang).t(`tarefas.effort.${e}.hint`)
export const EFFORT_COLORS: Record<Effort, string> = { rel: PALETTE.sage, lig: PALETTE.slate, cui: PALETTE.neutral, exi: PALETTE.clay, pro: PALETTE.gold }
export const LK = Object.keys(EFFORT_COLORS) as Effort[]

/** Name of a workspace; the built-in one is translated while it still has its original name. */
export const workspaceLabel = (w: { id: string; name: string }, lang: Language = 'pt-PT') => w.id === 'geral' && w.name === 'Geral' ? translator(lang).t('tarefas.workspace.geral') : w.name
export const TASK_TITLE_MAX = 90

export const priorityRank = (p: Priority) => PRIORITIES.indexOf(p)
export const nextPriority = (p: Priority) => PRIORITIES[(priorityRank(p) + 1) % PRIORITIES.length]
export const effortRank = (e: Task['effort']) => e ? LK.indexOf(e) : LK.length

/** A pending task with the defaults every new task gets. */
export const newTask = (id: string, fields: Pick<Task, 't'> & Partial<Task>): Task =>
  ({ id, due: '', p: 'media', d: false, effort: '', workspaceId: 'geral', ...fields })

/** Completes or reopens a task, recording the day it was completed. */
export function markDone(task: Task, done: boolean, today = todayIso()) {
  task.d = done
  if (done) task.doneAt = today
  else delete task.doneAt
}

/**
 * Writes to `task` only what changed between `base` (the task when its editor opened) and `edited`, so a
 * change that arrived meanwhile to another field is kept. The day and its time limit go together.
 */
export function applyTaskEdits(task: Task, base: Task, edited: Task) {
  const changed = (k: keyof Task) => (base[k] || undefined) !== (edited[k] || undefined)
  if (changed('t')) task.t = edited.t
  if (changed('p')) task.p = edited.p
  if (changed('effort')) task.effort = edited.effort
  if (changed('n')) task.n = edited.n
  const moved = changed('workspaceId')
  if (moved) task.workspaceId = edited.workspaceId
  if (changed('due') || changed('dueTime')) { task.due = edited.due; task.dueTime = edited.dueTime }
  // People chosen in one workspace don't carry over to another; the editor clears them on a move.
  if (moved || JSON.stringify(base.notify) !== JSON.stringify(edited.notify)) { if (edited.notify) task.notify = edited.notify; else delete task.notify }
  if (changed('d')) markDone(task, edited.d)
}

/** Label for a task's deadline and whether it is overdue. */
export function dueLabel(task: Pick<Task, 'due' | 'dueTime'>, today: string, time: string, lang: Language = 'pt-PT'): [string, boolean] {
  const { t } = translator(lang), d = task.due, at = task.dueTime ? `, ${task.dueTime}` : ''
  if (!d) return ['', false]; if (isOverdue(task, today, time)) return [t('tarefas.due.late'), true]; if (d === today) return [`${t('tarefas.due.today')}${at}`, false]
  if (d === addDays(today, 1)) return [`${t('tarefas.due.tomorrow')}${at}`, false]
  return [`${shortDate(d, lang)}${at}`, false]
}

/** Pending tasks due on or before `last` (overdue ones included); undated tasks are left out. */
export const tasksDueBy = (tasks: Task[], last: string) => tasks.filter(t => !t.d && t.due && t.due <= last)

/** Pending tasks, most urgent first: by due date (overdue first, undated last), then by priority. */
export const urgentTasks = (tasks: Task[]) => tasks.filter(t => !t.d)
  .sort((a, b) => dueKey(a).localeCompare(dueKey(b)) || priorityRank(a.p) - priorityRank(b.p))
