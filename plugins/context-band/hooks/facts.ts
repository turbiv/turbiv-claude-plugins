import { busyMinutes, dayOf, streaks, today } from './tally'
import type { Day, Ledger } from './tally'

export { triviaFacts } from './trivia'

// The facts the band can show, worked out from the saved record (./tally.ts),
// the clock and fixed trivia (./trivia.ts). Pure: nothing here calls the
// plugin API. Which fact shows when is decided elsewhere; this only says which
// are true now, and how urgent each kind is.
//
// A fact whose number would read 0 or 1 where that is dull is left out: each
// count has the smallest number worth showing.

// needs: the user is wanted. now: it just happened. mine: the user's own
// numbers. trivia: everything else.
export type Kind = 'needs' | 'now' | 'mine' | 'trivia'
export type Fact = { id: string; kind: Kind; text: string }

const MAX_LENGTH = 45
const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const LIVE_MS = 30 * MINUTE_MS
const BREAK_MS = 2 * HOUR_MS
// Records and comparisons start after this many days, so that the first week
// does not announce one thing after another.
const SETTLE_DAYS = 7
const COMPARE_DAYS = 30
const CHANGE = 0.2

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

// At most 45 characters as drawn (a character is a code point), cut with `…`.
export const clip = (text: string): string => {
  const chars = [...text]

  return chars.length <= MAX_LENGTH ? text : `${chars.slice(0, MAX_LENGTH - 1).join('').trimEnd()}…`
}

// Thousands with a comma. Not toLocaleString: the runtime may lack locale data.
const num = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

const plural = (n: number, one: string, many: string): string => `${num(n)} ${n === 1 ? one : many}`

// `38m` or `2h 14m`.
const span = (minutes: number): string => {
  const m = Math.floor(minutes)
  const h = Math.floor(m / 60)

  if (h === 0) return `${m}m`

  return m % 60 === 0 ? `${h}h` : `${h}h ${m % 60}m`
}

// A name in the middle of a fact is cut, not the end of the fact.
const named = (before: string, name: string, after: string): string => {
  const clean = [...name.replace(/[\u0000-\u001f\u007f]/g, ' ')]
  const room = MAX_LENGTH - [...before].length - [...after].length

  return `${before}${clean.length <= room ? clean.join('') : `${clean.slice(0, Math.max(room - 1, 1)).join('')}…`}${after}`
}

// ---- dates ----

const noon = (now: number, plusDays: number): number => {
  const d = new Date(now)

  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + plusDays, 12).getTime()
}

const dateOf = (now: number, plusDays: number): string => dayOf(noon(now, plusDays))

const daysBetween = (from: string, to: string): number => {
  const ordinal = (date: string): number => {
    const [y = 0, m = 1, d = 1] = date.split('-').map(Number)

    return Math.round(Date.UTC(y, m - 1, d) / 86_400_000)
  }

  return ordinal(to) - ordinal(from)
}

const dayNamed = (ledger: Ledger, date: string): Day | undefined => ledger.days.find(d => d.date === date)

const sum = (days: Day[], pick: (d: Day) => number): number => days.reduce((total, d) => total + pick(d), 0)

// The days before today that had a prompt: what every comparison is made with.
const earlierDays = (ledger: Ledger, now: number): Day[] => {
  const date = dayOf(now)

  return ledger.days.filter(d => d.date < date && (d.sums.prompts ?? 0) > 0)
}

// ---- round numbers ----

// 100, 250, 500, 1,000, 2,500, 5,000, 10,000 and so on.
const ROUNDS = ((): number[] => {
  const out: number[] = []

  for (let p = 100; p <= 1e9; p *= 10) out.push(p, p * 2.5, p * 5)

  return out
})()

const isRound = (n: number): boolean => ROUNDS.includes(n)

const nextRound = (n: number): number | undefined => ROUNDS.find(r => r > n)

// ---- records ----

// Each record in `best`: its text, and the smallest value worth announcing.
const RECORDS: Record<string, { floor: number; text: (v: number) => string }> = {
  filesInTurn: { floor: 2, text: v => `Most files changed in one turn: ${num(v)}` },
  toolsInTurn: { floor: 2, text: v => `Most actions in one turn: ${num(v)}` },
  toolsInMinute: { floor: 2, text: v => `Fastest minute yet: ${plural(v, 'action', 'actions')}` },
  promptsInSession: { floor: 2, text: v => `Longest chat yet: ${plural(v, 'prompt', 'prompts')}` },
  editLines: { floor: 2, text: v => `Biggest single edit yet: ${plural(v, 'line', 'lines')}` },
  promptWords: { floor: 2, text: v => `Your longest prompt yet: ${plural(v, 'word', 'words')}` },
  editsInRow: { floor: 2, text: v => `Most edits in a row to one file: ${num(v)}` },
  questionsInPrompt: { floor: 2, text: v => `Most questions in one prompt: ${num(v)}` },
  answerWords: { floor: 2, text: v => `Longest reply yet: ${plural(v, 'word', 'words')}` },
}

const BUSIEST_DAY_FLOOR = 10

const recordFacts = (ledger: Ledger, now: number): Fact[] => {
  const date = dayOf(now)

  if (daysBetween(ledger.since, date) < SETTLE_DAYS) return []

  const out: Fact[] = []

  for (const [key, best] of Object.entries(ledger.best)) {
    // A record is news on the day it was set, once; after that it is an
    // ordinary fact, except the busiest day, which is only ever news.
    const isNow = best.announced !== date && dayOf(best.at) === date
    const id = `record-${key}`

    if (key === 'busyDay') {
      if (isNow && best.value >= BUSIEST_DAY_FLOOR) out.push({ id, kind: 'now', text: `Busiest day yet: ${span(best.value)}` })

      continue
    }

    const record = Object.hasOwn(RECORDS, key) ? RECORDS[key] : undefined

    if (record === undefined || best.value < record.floor) continue

    out.push({ id, kind: isNow ? 'now' : 'mine', text: record.text(best.value) })
  }

  return out
}

// ---- comparisons ----

const average = (days: Day[], top: string, bottom: string): number | null => {
  const divisor = sum(days, d => d.sums[bottom] ?? 0)

  return divisor > 0 ? sum(days, d => d.sums[top] ?? 0) / divisor : null
}

const FAMILIES = ['Opus', 'Sonnet', 'Haiku'] as const

const familyShares = (days: Day[]): { shares: number[]; turns: number } => {
  const counts = FAMILIES.map(() => 0)
  let turns = 0

  for (const day of days) {
    for (const [model, n] of Object.entries(day.names.models ?? {})) {
      turns += n

      const i = FAMILIES.findIndex(f => model.toLowerCase().includes(f.toLowerCase()))

      if (i >= 0) counts[i] = (counts[i] ?? 0) + n
    }
  }

  return { shares: counts.map(c => (turns > 0 ? c / turns : 0)), turns }
}

const MIN_TURNS = 10

const modelMix = (ledger: Ledger, now: number): Fact[] => {
  const within = (from: number, to: number): Day[] =>
    ledger.days.filter(d => d.date >= dateOf(now, from) && d.date <= dateOf(now, to))
  const thisWeek = familyShares(within(-6, 0))
  const lastWeek = familyShares(within(-13, -7))

  if (thisWeek.turns < MIN_TURNS || lastWeek.turns < MIN_TURNS) return []

  const moves = FAMILIES.map((name, i) => ({ name, by: (thisWeek.shares[i] ?? 0) - (lastWeek.shares[i] ?? 0) }))
  const up = moves.reduce((a, b) => (b.by > a.by ? b : a))
  const down = moves.reduce((a, b) => (b.by < a.by ? b : a))

  if (up.by < CHANGE || -down.by < CHANGE) return []

  return [{ id: 'model-mix', kind: 'mine', text: `More ${up.name}, less ${down.name} than last week` }]
}

// The weekday with the most prompts a day, from days since install; four weeks
// of them are needed, and a tie says nothing.
const busiestWeekday = (ledger: Ledger, now: number): Fact[] => {
  const date = dayOf(now)
  const from = [dateOf(now, -59), ledger.since].reduce((a, b) => (a > b ? a : b))
  const length = daysBetween(from, date)

  if (length < 28) return []

  const prompts = new Array<number>(7).fill(0)
  const seen = new Array<number>(7).fill(0)

  for (let back = 1; back <= length; back++) {
    const at = noon(now, -back)
    const weekday = new Date(at).getDay()

    seen[weekday] = (seen[weekday] ?? 0) + 1
    prompts[weekday] = (prompts[weekday] ?? 0) + (dayNamed(ledger, dayOf(at))?.sums.prompts ?? 0)
  }

  const averages = prompts.map((p, i) => ((seen[i] ?? 0) > 0 ? p / (seen[i] ?? 1) : 0))
  const top = Math.max(...averages)
  const winners = averages.flatMap((a, i) => (a === top ? [i] : []))
  const winner = winners[0]

  if (winners.length !== 1 || winner === undefined || top < 1) return []

  return [{ id: 'busiest-weekday', kind: 'mine', text: `${WEEKDAYS[winner]}s are your busiest day so far` }]
}

const comparisons = (ledger: Ledger, now: number, day: Day): Fact[] => {
  const earlier = earlierDays(ledger, now)

  if (earlier.length < SETTLE_DAYS) return []

  const out: Fact[] = []
  const recent = earlier.filter(d => d.date >= dateOf(now, -COMPARE_DAYS))
  const todaysPrompts = day.sums.prompts ?? 0

  // "Last Friday" is the same weekday a week ago.
  const lastWeek = dayNamed(ledger, dateOf(now, -7))
  const busy = busyMinutes(day)

  if (lastWeek !== undefined && busy >= 30 && busyMinutes(lastWeek) > 0 && busy >= 2 * busyMinutes(lastWeek)) {
    out.push({ id: 'twice-as-busy', kind: 'mine', text: `Twice as busy as last ${WEEKDAYS[new Date(now).getDay()]}` })
  }

  if (recent.length >= SETTLE_DAYS && todaysPrompts >= 3) {
    const usual = average(recent, 'promptWords', 'prompts')
    const mine = average([day], 'promptWords', 'prompts')

    if (usual !== null && mine !== null && mine >= usual * (1 + CHANGE)) {
      out.push({ id: 'prompts-longer', kind: 'mine', text: 'Your prompts are longer than usual' })
    }
  }

  if ((day.sums.answers ?? 0) >= 3 && recent.length >= SETTLE_DAYS) {
    const usual = average(recent, 'answerWords', 'answers')
    const mine = average([day], 'answerWords', 'answers')

    if (usual !== null && mine !== null && mine >= usual * (1 + CHANGE)) {
      out.push({ id: 'answers-chattier', kind: 'mine', text: 'Claude is chattier than usual today' })
    }
  }

  return [...out, ...busiestWeekday(ledger, now), ...modelMix(ledger, now)]
}

// ---- the counts of today ----

type Count = { id: string; floor: number; value: number; text: (n: number) => string }

const counted = (counts: Count[]): Fact[] =>
  counts.filter(c => c.value >= c.floor).map(c => ({ id: c.id, kind: 'mine' as const, text: c.text(c.value) }))

const times = (n: number): string => (n === 2 ? 'twice' : `${num(n)} times`)

const topName = (names: Record<string, number> | undefined): [string, number] | null => {
  let top: [string, number] | null = null

  for (const [name, n] of Object.entries(names ?? {})) if (top === null || n > top[1]) top = [name, n]

  return top
}

const todaysFacts = (ledger: Ledger, now: number, day: Day): Fact[] => {
  const sums = day.sums
  const tops = day.tops
  const n = (key: string): number => sums[key] ?? 0
  const top = (key: string): number => Math.floor((tops[key] ?? 0) / MINUTE_MS)
  const changed = n('added') + n('removed')
  // A tool of an MCP server has a name nobody reads: it is passed over.
  const tool = topName(
    Object.fromEntries(Object.entries(day.names.tools ?? {}).filter(([name]) => !name.startsWith('mcp__'))),
  )
  const file = topName(day.names.files)
  const run = streaks(ledger.used, now)

  const facts = counted([
    { id: 'streak', floor: 3, value: run.current, text: v => `${num(v)} days in a row` },
    { id: 'worked', floor: 30, value: busyMinutes(day), text: v => `Claude worked ${span(v)}` },
    {
      id: 'lines',
      floor: 100,
      value: changed,
      // Only the sides above 0: "+150 −0" would print a 0.
      text: () =>
        [n('added') > 0 ? `+${num(n('added'))}` : '', n('removed') > 0 ? `−${num(n('removed'))}` : '']
          .filter(Boolean)
          .join(' '),
    },
    { id: 'longest-turn', floor: 10, value: top('turnMs'), text: v => `Longest turn today: ${span(v)}` },
    { id: 'prompts', floor: 15, value: n('prompts'), text: v => `You sent ${num(v)} prompts today` },
    { id: 'subagents', floor: 3, value: n('subagents'), text: v => `${num(v)} subagents helped today` },
    // The same number twice says nothing: only a longer one than the one that runs.
    { id: 'best-streak', floor: 2, value: run.best > run.current ? run.best : 0, text: v => `Best recent streak: ${num(v)} days` },
    { id: 'reads', floor: 50, value: n('reads'), text: v => `Claude opened files ${num(v)} times today` },
    { id: 'created', floor: 5, value: n('created'), text: v => `Claude created ${num(v)} new files today` },
    { id: 'first-option', floor: 3, value: n('firstOption'), text: v => `You took Claude's first option ${num(v)} times` },
    { id: 'sorry', floor: 2, value: n('sorry'), text: v => `Claude said sorry ${times(v)} today` },
    { id: 'please', floor: 3, value: n('please'), text: v => `You said please ${num(v)} times today` },
    { id: 'peak-sessions', floor: 2, value: tops.sessionsAtOnce ?? 0, text: v => `Today's peak: ${num(v)} sessions at once` },
    {
      id: 'subagents-total',
      floor: 5,
      value: Math.floor(n('subagentMs') / MINUTE_MS),
      text: v => `Subagents worked ${span(v)} in total today`,
    },
    { id: 'subagent-longest', floor: 10, value: top('subagentMs'), text: v => `Longest subagent job today: ${span(v)}` },
    { id: 'subagent-reads', floor: 50, value: n('subagentReads'), text: v => `Subagents opened ${num(v)} files for Claude` },
    { id: 'background-longest', floor: 10, value: top('backgroundMs'), text: v => `Longest background job today: ${span(v)}` },
    { id: 'sessions-today', floor: 3, value: n('sessions'), text: v => `You opened ${num(v)} sessions today` },
    { id: 'hops', floor: 5, value: n('hops'), text: v => `You hopped between sessions ${num(v)} times today` },
  ])

  if (tool !== null && tool[1] >= 50) {
    facts.push({ id: 'top-tool', kind: 'mine', text: named('Top tool today: ', tool[0], `, ${num(tool[1])} times`) })
  }

  if (file !== null && file[1] >= 5) {
    facts.push({ id: 'top-file', kind: 'mine', text: named('Most edited today: ', file[0], `, ${num(file[1])} times`) })
  }

  return facts
}

// ---- the rest ----

const weekTokens = (ledger: Ledger, now: number): number =>
  sum(
    ledger.days.filter(d => d.date >= dateOf(now, -6)),
    d => d.sums.tokens ?? 0,
  )

// About 100,000 words is a novel: at a token to three-quarters of a word, and
// counting the tokens of tool calls and thinking too, 100,000 tokens is a fair
// bar for "a novel's worth".
const NOVEL_TOKENS = 100_000

// Other sessions that asked the user something in the last half hour. This
// session is not counted: the user is already here.
const waitingElsewhere = (ledger: Ledger, now: number, session: string): number =>
  Object.entries(ledger.live).filter(([id, l]) => id !== session && l.waiting && now - l.seen <= LIVE_MS).length

const MILESTONES: Record<string, (n: string) => string> = {
  prompts: n => `Prompt ${n} since the crab came`,
  thanks: n => `Thank-you number ${n} since the crab came`,
}

const milestones = (ledger: Ledger, day: Day): Fact[] => {
  const out: Fact[] = []
  const sessions = ledger.total.sessions ?? 0
  const next = nextRound(sessions)

  // The totals count from install, and the text says so. A total can stay at a
  // round number for days: it is news on the day it got there, once.
  for (const [key, text] of Object.entries(MILESTONES)) {
    const total = ledger.total[key] ?? 0

    if (isRound(total) && (day.sums[key] ?? 0) > 0 && total > (ledger.milestones[key] ?? 0)) {
      out.push({ id: `milestone-${key}`, kind: 'now', text: text(num(total)) })
    }
  }

  if (next !== undefined && next - sessions <= 3) {
    const left = next - sessions

    out.push({
      id: 'sessions-near',
      kind: 'mine',
      text: `${left} more ${left === 1 ? 'session' : 'sessions'} with the crab ${left === 1 ? 'makes' : 'make'} ${num(next)}`,
    })
  }

  return out
}

export const countedFacts = (ledger: Ledger, now: number, session: string): Fact[] => {
  const day = today(ledger, now)
  const out: Fact[] = []
  const waiting = waitingElsewhere(ledger, now, session)

  if (waiting > 0) {
    out.push({
      id: 'others-wait',
      kind: 'needs',
      text: `${waiting} other ${waiting === 1 ? 'session waits' : 'sessions wait'} for your answer`,
    })
  }

  // The stretch ends with a gap over 30 minutes: until then it is still going.
  if (ledger.lastPrompt !== null && now - ledger.lastPrompt.at <= LIVE_MS && now - ledger.stretchFrom > BREAK_MS) {
    const hours = Math.floor((now - ledger.stretchFrom) / HOUR_MS)

    out.push({ id: 'no-break', kind: 'mine', text: `${hours} hours without a break` })
  }

  if (weekTokens(ledger, now) >= NOVEL_TOKENS) {
    out.push({ id: 'novel', kind: 'mine', text: "Claude wrote a novel's worth this week" })
  }

  out.push(...todaysFacts(ledger, now, day), ...comparisons(ledger, now, day), ...milestones(ledger, day), ...recordFacts(ledger, now))

  return out.map(f => ({ ...f, text: clip(f.text) }))
}
