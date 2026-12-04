import type { EngineInterface } from 'claude-code'

// The saved record the band's facts are read from: what Claude and the user did
// on each of the last 60 days, lifetime totals, records and the days with a
// prompt. Counts only: never the text of a prompt or a reply. Every session
// gathers a Delta in memory and merges it in when a turn ends; the store is
// shared by all sessions, so the merge is a compare-and-set that starts over
// from the newer value when it loses.

export type Day = {
  date: string // local, YYYY-MM-DD
  minutes: string // 1,440 bits as 360 hex characters, or ''
  sums: Record<string, number>
  tops: Record<string, number> // the day's largest single value
  names: Record<string, Record<string, number>> // 'tools', 'models', 'files'
}

// announced: the day the record was last announced, or ''.
export type Best = { value: number; at: number; announced: string }

export type Ledger = {
  v: 1
  since: string // the day counting began
  days: Day[] // oldest first, at most 60
  total: Record<string, number>
  best: Record<string, Best>
  used: string[] // days with a prompt, oldest first, at most 400
  live: Record<string, { seen: number; waiting: boolean }> // by session id
  lastPrompt: { at: number; session: string } | null
  stretchFrom: number // first prompt since the last 30-minute gap
  github: Record<string, { at: number; text: string | null }>
  milestones: Record<string, number> // the total each milestone was last announced at
}

export type Delta = {
  sums: Record<string, number>
  tops: Record<string, number>
  best: Record<string, number>
  names: Record<string, Record<string, number>>
  busy: { from: number; to: number }[] // working time, without waiting on the user
  prompts: { at: number }[]
}

const STORE_KEY = 'facts'
const MAX_DAYS = 60
const MAX_USED = 400
const MAX_TRIES = 5
const GAP_MS = 30 * 60_000
const MINUTE_MS = 60_000
const DAY_MINUTES = 1_440
const HEX_LENGTH = DAY_MINUTES / 4
const BUSY_DAY = 'busyDay'

export const EMPTY = (): Delta => ({
  sums: {},
  tops: {},
  best: {},
  names: {},
  busy: [],
  prompts: [],
})

const pad = (n: number): string => String(n).padStart(2, '0')

// The computer's local day.
export const dayOf = (at: number): string => {
  const d = new Date(at)

  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

const parts = (date: string): [number, number, number] => {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number)

  return [y, m, d]
}

// Whole days, so that two dates subtract without the clock changing in between.
const ordinal = (date: string): number => {
  const [y, m, d] = parts(date)

  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000)
}

const midnight = (date: string, plusDays = 0): number => {
  const [y, m, d] = parts(date)

  return new Date(y, m - 1, d + plusDays).getTime()
}

const emptyDay = (date: string): Day => ({ date, minutes: '', sums: {}, tops: {}, names: {} })

// ---- reading what the store holds, which may be anything ----

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const isNumbers = (value: unknown): value is Record<string, number> =>
  isRecord(value) && Object.values(value).every(isNumber)

const isNames = (value: unknown): value is Record<string, Record<string, number>> =>
  isRecord(value) && Object.values(value).every(isNumbers)

const isDay = (value: unknown): value is Day =>
  isRecord(value) &&
  typeof value.date === 'string' &&
  DATE.test(value.date) &&
  typeof value.minutes === 'string' &&
  (value.minutes === '' || new RegExp(`^[0-9a-f]{${HEX_LENGTH}}$`).test(value.minutes)) &&
  isNumbers(value.sums) &&
  isNumbers(value.tops) &&
  isNames(value.names)

const isBest = (value: unknown): value is Best =>
  isRecord(value) && isNumber(value.value) && isNumber(value.at) && typeof value.announced === 'string'

const isLive = (value: unknown): value is { seen: number; waiting: boolean } =>
  isRecord(value) && isNumber(value.seen) && typeof value.waiting === 'boolean'

const isGithub = (value: unknown): value is { at: number; text: string | null } =>
  isRecord(value) && isNumber(value.at) && (value.text === null || typeof value.text === 'string')

const everyValue = (value: unknown, test: (v: unknown) => boolean): boolean =>
  isRecord(value) && Object.values(value).every(test)

const isDates = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(d => typeof d === 'string' && DATE.test(d))

// null: no usable record. Anything with a field of the wrong type is not one,
// because counting on from half a record would be worse than starting over.
export const parseLedger = (stored: unknown): Ledger | null => {
  if (!isRecord(stored) || stored.v !== 1) return null

  const { since, days, total, best, used, live, lastPrompt, stretchFrom, github } = stored
  // Absent in a record from before it was kept.
  const { milestones = {} } = stored

  const lastPromptOk =
    lastPrompt === null || (isRecord(lastPrompt) && isNumber(lastPrompt.at) && typeof lastPrompt.session === 'string')

  if (
    typeof since !== 'string' ||
    !Array.isArray(days) ||
    !days.every(isDay) ||
    !isNumbers(total) ||
    !everyValue(best, isBest) ||
    !isDates(used) ||
    !everyValue(live, isLive) ||
    !lastPromptOk ||
    !isNumber(stretchFrom) ||
    !everyValue(github, isGithub) ||
    !isNumbers(milestones)
  ) {
    return null
  }

  return {
    v: 1,
    since,
    days: days.slice(-MAX_DAYS),
    total,
    best: best as Ledger['best'],
    used: used.slice(-MAX_USED),
    live: live as Ledger['live'],
    lastPrompt: lastPrompt as Ledger['lastPrompt'],
    stretchFrom,
    github: github as Ledger['github'],
    milestones,
  }
}

const sortedDates = (dates: Iterable<string>): string[] => [...new Set(dates)].sort().slice(-MAX_USED)

export const freshLedger = (now: number, used: string[] = []): Ledger => ({
  v: 1,
  since: dayOf(now),
  days: [],
  total: {},
  best: {},
  used: sortedDates(used),
  live: {},
  lastPrompt: null,
  stretchFrom: 0,
  github: {},
  milestones: {},
})

// ---- the minutes of a day ----

const decode = (hex: string): number[] =>
  hex === '' ? new Array<number>(HEX_LENGTH).fill(0) : [...hex].map(c => parseInt(c, 16))

const encode = (nibbles: number[]): string => nibbles.map(n => n.toString(16)).join('')

// The minutes [from, to) of the day switched on, those already on kept.
const markMinutes = (hex: string, from: number, to: number): string => {
  const nibbles = decode(hex)

  for (let i = Math.max(from, 0); i < Math.min(to, DAY_MINUTES); i++) {
    nibbles[i >> 2] = (nibbles[i >> 2] ?? 0) | (1 << (i & 3))
  }

  return encode(nibbles)
}

const BITS = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4]

export const busyMinutes = (day: Day): number =>
  decode(day.minutes).reduce((sum, n) => sum + (BITS[n] ?? 0), 0)

// A span of working time cut at midnights: the minutes it covers, by day. A
// minute counts in whole, so a turn of a few seconds still marks one.
const spread = (from: number, to: number): Map<string, [number, number][]> => {
  const out = new Map<string, [number, number][]>()
  // A clock that jumped or a lost end must not make this loop for long.
  let at = Math.max(from, to - 3 * 86_400_000)

  while (at < to) {
    const date = dayOf(at)
    const start = midnight(date)
    const end = Math.min(to, midnight(date, 1))

    out.set(date, [
      ...(out.get(date) ?? []),
      [Math.floor((at - start) / MINUTE_MS), Math.ceil((end - start) / MINUTE_MS)],
    ])
    at = end
  }

  return out
}

// ---- merging ----

// Plain objects are built with Object.fromEntries, which defines an own key
// even when it is called __proto__: a file name is not trusted.
const addCounts = (a: Record<string, number>, b: Record<string, number>): Record<string, number> => {
  const sum = new Map(Object.entries(a))

  for (const [k, v] of Object.entries(b)) sum.set(k, (sum.get(k) ?? 0) + v)

  return Object.fromEntries(sum)
}

const maxCounts = (a: Record<string, number>, b: Record<string, number>): Record<string, number> => {
  const top = new Map(Object.entries(a))

  for (const [k, v] of Object.entries(b)) top.set(k, Math.max(top.get(k) ?? v, v))

  return Object.fromEntries(top)
}

const addNames = (
  a: Record<string, Record<string, number>>,
  b: Record<string, Record<string, number>>,
): Record<string, Record<string, number>> => {
  const sum = new Map(Object.entries(a))

  for (const [k, v] of Object.entries(b)) sum.set(k, addCounts(sum.get(k) ?? {}, v))

  return Object.fromEntries(sum)
}

// A delta into the ledger. Counts belong to the day of `now`; working time to
// the days it was spent on, so a turn over midnight is split. Merging is
// adding, taking the larger and joining minutes, so two sessions' deltas give
// the same day in either order. A best only rises, and keeps its `announced`
// so that a record is announced once a day.
export const mergeDelta = (ledger: Ledger, delta: Delta, session: string, now: number): Ledger => {
  const date = dayOf(now)
  const byDate = new Map(ledger.days.map(d => [d.date, d]))
  const touched = new Set<string>()
  const get = (d: string): Day => byDate.get(d) ?? emptyDay(d)

  const counted = get(date)

  byDate.set(date, {
    ...counted,
    sums: addCounts(counted.sums, delta.sums),
    tops: maxCounts(counted.tops, delta.tops),
    names: addNames(counted.names, delta.names),
  })

  for (const { from, to } of delta.busy) {
    for (const [d, spans] of spread(from, to)) {
      const day = get(d)
      const minutes = spans.reduce((hex, [a, b]) => markMinutes(hex, a, b), day.minutes)

      byDate.set(d, { ...day, minutes })
      touched.add(d)
    }
  }

  // Files are for "most edited today" and are not kept for the days before.
  const days = [...byDate.values()]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .slice(-MAX_DAYS)
    .map(d => (d.date === date || Object.keys(d.names.files ?? {}).length === 0 ? d : { ...d, names: omitFiles(d.names) }))

  const candidates = new Map(Object.entries(delta.best))

  for (const d of touched) {
    const minutes = busyMinutes(byDate.get(d) ?? emptyDay(d))

    candidates.set(BUSY_DAY, Math.max(candidates.get(BUSY_DAY) ?? 0, minutes))
  }

  const best = new Map(Object.entries(ledger.best))

  for (const [k, value] of candidates) {
    const held = best.get(k)

    if (held === undefined) best.set(k, { value, at: now, announced: '' })
    else if (value > held.value) best.set(k, { ...held, value, at: now })
  }

  const used = sortedDates([...ledger.used, ...delta.prompts.map(p => dayOf(p.at))])

  let { lastPrompt, stretchFrom } = ledger

  for (const { at } of [...delta.prompts].sort((a, b) => a.at - b.at)) {
    if (lastPrompt !== null && at <= lastPrompt.at) continue
    if (lastPrompt === null || at - lastPrompt.at > GAP_MS) stretchFrom = at
    lastPrompt = { at, session }
  }

  return {
    ...ledger,
    days,
    total: addCounts(ledger.total, delta.sums),
    best: Object.fromEntries(best),
    used,
    lastPrompt,
    stretchFrom,
  }
}

const omitFiles = (names: Day['names']): Day['names'] =>
  Object.fromEntries(Object.entries(names).filter(([k]) => k !== 'files'))

export const today = (ledger: Ledger, now: number): Day => {
  const date = dayOf(now)

  return ledger.days.find(d => d.date === date) ?? emptyDay(date)
}

// Days in a row with a prompt, counted back from today; today without its
// first prompt does not break the run that ends yesterday. The best is the
// longest run in the days kept.
export const streaks = (used: string[], now: number): { current: number; best: number } => {
  const days = new Set(used.map(ordinal))
  const sorted = [...days].sort((a, b) => a - b)
  const top = ordinal(dayOf(now))

  let current = 0

  for (let d = days.has(top) ? top : top - 1; days.has(d); d--) current++

  let best = 0
  let run = 0

  for (const [i, d] of sorted.entries()) {
    run = i > 0 && sorted[i - 1] === d - 1 ? run + 1 : 1
    best = Math.max(best, run)
  }

  return { current, best }
}

// ---- the store ----

export async function readLedger($: EngineInterface): Promise<Ledger | null> {
  try {
    return parseLedger(await $.store.get(STORE_KEY))
  } catch {
    return null
  }
}

// A record a newer version of the plugin wrote: its `v` is a number above 1.
// It is not ours to replace.
const isNewer = (stored: unknown): boolean =>
  isRecord(stored) && typeof stored.v === 'number' && stored.v > 1

// Reads the newest record, applies the change and writes it only if nobody
// wrote in between; if somebody did, applies it again to what they wrote. A read
// or write the store refuses (its lock was busy) uses up a try like a lost one.
// After a few misses it gives up: the band carries on, and the counts may be
// lost. A record that cannot be read is replaced by an empty one, unless a
// newer version wrote it: then the change is dropped.
export async function changeLedger($: EngineInterface, change: (l: Ledger) => Ledger): Promise<void> {
  for (let i = 0; i < MAX_TRIES; i++) {
    try {
      const held = await $.store.get(STORE_KEY, { isVersioned: true })
      const parsed = parseLedger(held.value)

      if (parsed === null && isNewer(held.value)) return

      const next = change(parsed ?? freshLedger(Date.now()))
      const { isSet } = await $.store.set(STORE_KEY, next, { ifVersion: held.version })

      if (isSet) return
    } catch {
      // The store is a convenience: nothing here may reach the session.
    }
  }
}

async function jsonlDays($: EngineInterface, dir: string): Promise<string[]> {
  try {
    return (await $.fs.list(dir))
      .filter(f => f.kind === 'file' && f.name.endsWith('.jsonl') && f.mtimeMs > 0)
      .map(f => dayOf(f.mtimeMs))
  } catch {
    return []
  }
}

// With no record yet, the days of the chat files in Claude Code's folder are
// the days used: only names and dates, never a file is read. Only the main
// chats are looked at (projects/*/*.jsonl), not the subagents' below them. One
// session wins the write with ifVersion 0; if the folder cannot be listed, the
// count starts from nothing.
export async function firstFill($: EngineInterface, now: number): Promise<void> {
  try {
    const held = await $.store.get(STORE_KEY, { isVersioned: true })

    if (held.version !== 0) return

    const config = await $.env.get('CLAUDE_CONFIG_DIR')
    const home = config === undefined || config === '' ? await $.env.get('HOME') : undefined
    const root = config !== undefined && config !== '' ? config : home ? `${home}/.claude` : undefined

    let used: string[] = []

    if (root !== undefined) {
      try {
        const folders = (await $.fs.list(`${root}/projects`)).filter(e => e.kind === 'dir')

        used = (await Promise.all(folders.map(f => jsonlDays($, `${root}/projects/${f.name}`)))).flat()
      } catch {
        used = []
      }
    }

    await $.store.set(STORE_KEY, freshLedger(now, used), { ifVersion: 0 })
  } catch {
    // Counting starts from today.
  }
}
