import type { EngineInterface, On } from 'claude-code'

import { EMPTY, changeLedger, firstFill, mergeDelta } from './tally'
import type { Delta, Ledger } from './tally'

// Counts what happens in a session and merges it into the saved record
// (./tally.ts) when a turn ends. Only counts are kept: the text of a prompt or
// a reply is read for its words and dropped. Nothing here may reach the
// session or hold up a tool call or a prompt: every entry point catches, and
// the store is written at the end of a turn and when the session starts or
// stops waiting, never in between.
//
// The calls come from the hooks ./activity.ts and ./pace.ts already have (a
// module hooks an event once); `session.state` is hooked here.

type Args = Record<string, unknown>
type Span = { from: number; to: number }

const COUNTED_ORIGINS = new Set(['composer', 'bridge', 'sdk', 'unclassified'])
const MINUTE_MS = 60_000
const AT_ONCE_MS = 5 * MINUTE_MS
const LIVE_MS = 30 * MINUTE_MS
const WAIT_KEPT_MS = 2 * 60 * MINUTE_MS

// The bookkeeping below is the module's own: a reload starts it over.
let isCounting = false
let sessionId = 'session'
let delta: Delta = EMPTY()
let model = ''

// In the turn that runs, and in the session.
let turnTools = 0
let turnFiles = new Set<string>()
let editFile = ''
let editRun = 0
let callTimes: number[] = []
let sessionPrompts = 0
let waitingSince: number | null = null
let waits: Span[] = []
const background = new Map<string, number>()

// Everything that talks to the engine or the store runs here, one after the
// other, behind the hook that raised it: a hook never waits for the store, and
// the saves of one session keep their order.
let chain: Promise<void> = Promise.resolve()

const enqueue = (job: () => Promise<void>): void => {
  chain = chain.then(job).catch(() => undefined)
}

const reset = (): void => {
  delta = EMPTY()
  model = ''
  turnTools = 0
  turnFiles = new Set()
  editFile = ''
  editRun = 0
  callTimes = []
  sessionPrompts = 0
  waitingSince = null
  waits = []
  background.clear()
}

const bump = (sums: Record<string, number>, key: string, by = 1): void => {
  sums[key] = (sums[key] ?? 0) + by
}

const raise = (tops: Record<string, number>, key: string, value: number): void => {
  tops[key] = Math.max(tops[key] ?? value, value)
}

const nameOf = (kind: string, name: string): void => {
  const names = (delta.names[kind] ??= {})

  bump(names, name)
}

async function now($: EngineInterface): Promise<number> {
  try {
    return await $.clock.now()
  } catch {
    return Date.now()
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const wordsOf = (text: string): number => text.split(/\s+/).filter(Boolean).length

const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

// Lines the patch of an Edit or Write result added and removed.
const patchLines = (result: Record<string, unknown>): { added: number; removed: number } => {
  let added = 0
  let removed = 0

  if (Array.isArray(result.structuredPatch)) {
    for (const hunk of result.structuredPatch) {
      const lines: unknown = isRecord(hunk) ? hunk.lines : undefined

      if (!Array.isArray(lines)) continue

      for (const line of lines) {
        if (typeof line !== 'string') continue
        if (line.startsWith('+')) added++
        else if (line.startsWith('-')) removed++
      }
    }
  }

  return { added, removed }
}

const linesOf = (content: string): number => {
  if (content === '') return 0

  return content.split('\n').length - (content.endsWith('\n') ? 1 : 0)
}

// How many of the questions were answered with the label of their first option.
const firstOptions = (result: Record<string, unknown>): number => {
  const { questions, answers } = result

  if (!Array.isArray(questions) || !isRecord(answers)) return 0

  return questions.filter(q => {
    if (!isRecord(q) || typeof q.question !== 'string' || !Array.isArray(q.options)) return false

    const first: unknown = q.options[0]

    return isRecord(first) && typeof first.label === 'string' && answers[q.question] === first.label
  }).length
}

const countEdit = (tool: string, args: Args, result: Record<string, unknown>, isSubagent: boolean): void => {
  const path =
    typeof result.filePath === 'string' ? result.filePath : typeof args.file_path === 'string' ? args.file_path : ''
  const isCreate = tool === 'Write' && result.type === 'create'
  const patch = patchLines(result)
  const added = isCreate ? linesOf(typeof result.content === 'string' ? result.content : '') : patch.added
  const removed = isCreate ? 0 : patch.removed

  bump(delta.sums, 'added', added)
  bump(delta.sums, 'removed', removed)

  if (isCreate) bump(delta.sums, 'created')

  if (path !== '') nameOf('files', baseName(path))

  if (isSubagent) return

  if (path !== '') turnFiles.add(path)

  if (tool === 'Edit') {
    raise(delta.best, 'editLines', added + removed)
    editRun = path === editFile ? editRun + 1 : 1
    editFile = path
    raise(delta.best, 'editsInRow', editRun)
  }
}

// One finished tool call. Called from the tool.call hook, after the call ran.
export function noteTool(call: {
  tool: string
  args: Args
  result: unknown
  isError: boolean
  isSubagent: boolean
}): void {
  try {
    if (!isCounting) return

    const { tool, args, result, isError, isSubagent } = call

    bump(delta.sums, 'tools')
    nameOf('tools', tool)

    if (!isSubagent) {
      turnTools++
      raise(delta.best, 'toolsInTurn', turnTools)
    }

    const at = Date.now()

    callTimes = [...callTimes.filter(t => t > at - MINUTE_MS), at]
    raise(delta.best, 'toolsInMinute', callTimes.length)

    if (isError || !isRecord(result)) return

    if (tool === 'Read') {
      bump(delta.sums, 'reads')

      if (isSubagent) bump(delta.sums, 'subagentReads')
    } else if (tool === 'Edit' || tool === 'Write') {
      countEdit(tool, args, result, isSubagent)
    } else if (tool === 'Agent' || tool === 'Task') {
      bump(delta.sums, 'subagents')
    } else if (tool === 'AskUserQuestion') {
      bump(delta.sums, 'firstOption', firstOptions(result))
    }

    if (!isSubagent) raise(delta.best, 'filesInTurn', turnFiles.size)
  } catch {
    // Counting is a convenience.
  }
}

// A session counts when a person can be at it: from session.start when it is
// interactive or has a surface, or when a surface attaches later.
export async function startCounting($: EngineInterface, isPerson: boolean): Promise<void> {
  if (!isPerson || isCounting) return

  isCounting = true
  bump(delta.sums, 'sessions')

  const when = now($)

  enqueue(async () => {
    try {
      sessionId = await $.session.id()
    } catch {
      sessionId = 'session'
    }

    await firstFill($, await when)
  })
}

const SPEECH = {
  please: /\bplease\b/i,
  thanks: /\b(?:thanks|thank you|thx)\b/i,
  sorry: /\bsorry\b/i,
}

// One prompt of the user's. Slash commands come in with the origin `command`.
export async function notePrompt($: EngineInterface, text: string, origin: string): Promise<void> {
  try {
    if (!isCounting || !COUNTED_ORIGINS.has(origin)) return

    const when = now($)
    const words = wordsOf(text)
    const questions = [...text].filter(c => c === '?').length
    const hasPlease = SPEECH.please.test(text)
    const hasThanks = SPEECH.thanks.test(text)

    enqueue(async () => {
      bump(delta.sums, 'prompts')
      bump(delta.sums, 'promptWords', words)

      if (hasPlease) bump(delta.sums, 'please')

      if (hasThanks) bump(delta.sums, 'thanks')

      raise(delta.best, 'promptWords', words)
      raise(delta.best, 'questionsInPrompt', questions)
      raise(delta.best, 'promptsInSession', ++sessionPrompts)
      delta.prompts.push({ at: await when })
    })
  } catch {
    // Counting is a convenience.
  }
}

export function noteModel(name: string): void {
  model = name
}

// Working time from `from` to `to`, without the spans spent waiting.
const withoutWaits = (from: number, to: number, spans: Span[]): Span[] => {
  let free: Span[] = [{ from, to }]

  for (const wait of spans) {
    free = free.flatMap(s =>
      wait.to <= s.from || wait.from >= s.to
        ? [s]
        : [
            ...(wait.from > s.from ? [{ from: s.from, to: wait.from }] : []),
            ...(wait.to < s.to ? [{ from: wait.to, to: s.to }] : []),
          ],
    )
  }

  return free
}

// The delta so far and the session's state into the record, merged into what
// is there. Whatever the store refuses is lost.
async function save($: EngineInterface, at: number, isWaiting: boolean): Promise<void> {
  const mine = delta

  delta = EMPTY()

  const session = sessionId

  await changeLedger($, ledger => {
    const live = Object.fromEntries(
      Object.entries({ ...ledger.live, [session]: { seen: at, waiting: isWaiting } }).filter(
        ([, l]) => at - l.seen <= LIVE_MS,
      ),
    )
    const atOnce = Object.values(live).filter(l => at - l.seen <= AT_ONCE_MS).length
    const first = [...mine.prompts].sort((a, b) => a.at - b.at)[0]
    const hops =
      first !== undefined &&
      ledger.lastPrompt !== null &&
      ledger.lastPrompt.session !== session &&
      first.at > ledger.lastPrompt.at
        ? 1
        : 0
    const sums = { ...mine.sums }

    if (hops > 0) sums.hops = (sums.hops ?? 0) + hops

    const merged: Ledger = mergeDelta(
      ledger,
      { ...mine, sums, tops: { ...mine.tops, sessionsAtOnce: atOnce } },
      session,
      at,
    )

    return { ...merged, live }
  })
}

// The part of [from, to) not spent waiting on the person.
const workedSpans = (from: number, to: number, at: number): Span[] =>
  withoutWaits(from, to, waitingSince === null ? waits : [...waits, { from: waitingSince, to: at }])

// A turn ended: the main loop's, or a subagent's. The save runs behind the
// hook, not in it.
export async function noteTurnEnd(
  $: EngineInterface,
  turn: { answer: string; durationMs: number; isSubagent: boolean; tokens: number; isAborted?: boolean },
): Promise<void> {
  try {
    if (!isCounting) return

    const when = now($)
    // Only counts leave this call: the text is not kept.
    const words = wordsOf(turn.answer)
    const isSorry = SPEECH.sorry.test(turn.answer)

    enqueue(async () => {
      const at = await when
      const busy = workedSpans(at - turn.durationMs, at, at)
      const worked = busy.reduce((sum, s) => sum + (s.to - s.from), 0)

      bump(delta.sums, 'tokens', turn.tokens)

      if (turn.isSubagent) {
        bump(delta.sums, 'subagentMs', worked)
        raise(delta.tops, 'subagentMs', worked)
      } else {
        delta.busy.push(...busy)
        raise(delta.tops, 'turnMs', worked)

        // An interrupted answer is cut off: it says nothing of the answers.
        if (turn.isAborted !== true) {
          bump(delta.sums, 'answers')
          bump(delta.sums, 'answerWords', words)
          raise(delta.best, 'answerWords', words)

          if (isSorry) bump(delta.sums, 'sorry')
        }

        if (model !== '') nameOf('models', model)

        turnTools = 0
        turnFiles = new Set()
        editFile = ''
        editRun = 0
      }

      // A wait that ended before this turn began is of no use to a later one.
      waits = waits.filter(w => w.to > at - WAIT_KEPT_MS)

      await save($, at, waitingSince !== null)
    })
  } catch {
    // Counting is a convenience.
  }
}

// The session started or stopped waiting on the person: the record says so
// for the other sessions, and the time waited leaves the turn's.
export async function noteState($: EngineInterface, status: 'busy' | 'waiting' | 'idle'): Promise<void> {
  try {
    if (!isCounting) return

    const isWaiting = status === 'waiting'
    const when = now($)

    enqueue(async () => {
      if (isWaiting === (waitingSince !== null)) return

      const at = await when

      if (isWaiting) {
        waitingSince = at
      } else if (waitingSince !== null) {
        waits.push({ from: waitingSince, to: at })
        waitingSince = null
      }

      await save($, at, isWaiting)
    })
  } catch {
    // Counting is a convenience.
  }
}

// Background work, by the engine's id for it: from where it began to where it
// ended. An end for an id never seen (a reload came between) counts nothing.
export function noteBackgroundStart(id: string): void {
  if (isCounting && !background.has(id)) background.set(id, Date.now())
}

export function noteBackgroundEnd(id: string): void {
  try {
    const began = background.get(id)

    if (began === undefined) return

    background.delete(id)
    raise(delta.tops, 'backgroundMs', Date.now() - began)
  } catch {
    // Counting is a convenience.
  }
}

// A reload or a new session starts the counting over.
export function resetCounting(): void {
  isCounting = false
  sessionId = 'session'
  reset()
}

export function hookCount(on: On): void {
  on('session.state', async ($, e, next) => {
    void noteState($, e.status)

    return next(e)
  })
}
