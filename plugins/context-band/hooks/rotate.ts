import { atom, read, update } from 'claude-code'
import type { EngineInterface, Timer } from 'claude-code'

import { noteBeat } from './count'
import { countedFacts, triviaFacts } from './facts'
import type { Kind } from './facts'
import { LOOKUPS, findFact, resetLookups } from './lookups'
import { changeLedger, dayOf, readLedger } from './tally'

// Which fact shows, and when. Every FACT_MS a new one takes the song's place in
// the band, unless a song is playing: then there is no fact, nothing advances
// and nothing is looked up. The kinds take turns as the design says
// (./facts.ts); `order` is the pure part, which only ranks the ids, and the
// timer tries them best first.
//
// Written here, read by ./register.tsx, which declares the same atoms.
const fact = atom({ plugin: 'context-band', key: 'fact' } as const, null)
const track = atom({ plugin: 'context-band', key: 'track' } as const, null)

export const FACT_MS = 20_000
// A lookup that has not answered by then loses its turn; it runs on, to fill
// its cache for later.
const LOOKUP_WAIT_MS = 2_000

const MINUTE_MS = 60_000
const NEEDS_EVERY = 3
const NEEDS_GAP_MS = 10 * MINUTE_MS
const MINE_GAP_MS = 10 * MINUTE_MS
const SPECIAL_GAP_MS = 15 * MINUTE_MS
const NEWS_GAP_MS = 24 * 60 * MINUTE_MS
const MINE_SHARE = 2 / 3
const KEPT = 400

// shown: what showed. passed: what was tried and gave no text (a lookup that
// has nothing to say): that was its turn in the round all the same.
export type Turn = {
  count: number
  shown: { id: string; at: number }[]
  passed: { id: string; at: number }[]
}

type Entry = { id: string; kind: Kind }

const shuffled = (ids: string[], random: () => number): string[] => {
  const out = [...ids]

  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    const held = out[i] as string

    out[i] = out[j] as string
    out[j] = held
  }

  return out
}

// A fact of the minute (12:34) is true for a minute only.
const isSpecialMinute = (id: string): boolean => id.startsWith('minute-')

// The ids of one kind in the order to try them: those not yet shown in this
// round first, each group at random. A round ends once every id of the kind has
// had its turn.
const rounded = (ids: string[], turn: Turn, random: () => number): string[] => {
  const all = new Set(ids)
  let round = new Set<string>()
  // Stable: at the same time, what was passed over came before what showed.
  const history = [...turn.passed, ...turn.shown].sort((a, b) => a.at - b.at)

  for (const { id } of history) {
    if (!all.has(id)) continue

    round.add(id)

    if (round.size >= all.size) round = new Set()
  }

  return [
    ...shuffled(ids.filter(id => !round.has(id)), random),
    ...shuffled(ids.filter(id => round.has(id)), random),
  ]
}

// The ids of the pool, best first: the first that gives a text is shown.
// 1. Every third turn, what needs the user, each fact at most every 10 minutes.
// 2. News (a record, a milestone, a special minute) takes the next turn, once;
//    special minutes at least 15 minutes apart.
// 3. Otherwise about two in three turns go to the user's own numbers, the rest
//    to trivia; each falls back on the other. An own number that had its turn in
//    the last 10 minutes goes behind trivia: with only a few of them, the same
//    ones would fill the band.
// The fact that showed last is left out: never twice in a row.
export const order = (pool: Entry[], turn: Turn, now: number, random: () => number): string[] => {
  const ids = (kind: Kind): string[] => pool.filter(f => f.kind === kind).map(f => f.id)
  const lastShown = (id: string): number =>
    turn.shown.reduce((last, s) => (s.id === id ? Math.max(last, s.at) : last), -Infinity)
  const isSpecialRecent = turn.shown.some(s => isSpecialMinute(s.id) && now - s.at < SPECIAL_GAP_MS)

  const news = ids('now').filter(id =>
    isSpecialMinute(id) ? !isSpecialRecent : now - lastShown(id) >= NEWS_GAP_MS,
  )
  const needs =
    turn.count % NEEDS_EVERY === NEEDS_EVERY - 1
      ? ids('needs').filter(id => now - lastShown(id) >= NEEDS_GAP_MS)
      : []
  const recent = new Set([...turn.passed, ...turn.shown].filter(s => now - s.at < MINE_GAP_MS).map(s => s.id))
  const mine = rounded(ids('mine'), turn, random)
  const due = mine.filter(id => !recent.has(id))
  const trivia = rounded(ids('trivia'), turn, random)
  const last = turn.shown.at(-1)?.id

  return [
    ...shuffled(needs, random),
    ...shuffled(news, random),
    ...(random() < MINE_SHARE ? [...due, ...trivia] : [...trivia, ...due]),
    ...mine.filter(id => recent.has(id)),
  ].filter(id => id !== last)
}

// ---- asking ----

// Lookups still running, so that one is never started twice.
const pending = new Map<string, Promise<string | null>>()

// How to start a lookup: the id's own closure over `$` and the time.
export type Start = () => Promise<string | null>

// undefined: no answer yet.
async function ask($: EngineInterface, id: string, start: Start): Promise<string | null | undefined> {
  if (pending.has(id)) return undefined

  const run = start().catch(() => null)

  pending.set(id, run)
  void run.then(() => pending.delete(id))

  return new Promise(resolve => {
    const timer = $.clock.after(LOOKUP_WAIT_MS, () => resolve(undefined))

    void run.then(text => {
      timer.cancel()
      resolve(text)
    })
  })
}

// The first id that gives a text. A lookup that gives none, or is too slow, is
// skipped in favour of the next id; only the one that gives none had its turn.
export async function firstText(
  $: EngineInterface,
  ids: string[],
  texts: ReadonlyMap<string, string>,
  lookups: ReadonlyMap<string, Start>,
  passed: string[] = [],
): Promise<{ id: string; text: string } | null> {
  for (const id of ids) {
    const known = texts.get(id)
    const start = lookups.get(id)
    const text = known ?? (start === undefined ? null : await ask($, id, start))

    if (text) return { id, text }

    if (start !== undefined && text !== undefined) passed.push(id)
  }

  return null
}

// ---- the timer ----

let turn: Turn = { count: 0, shown: [], passed: [] }
let timer: Timer | undefined
let isBusy = false

const RECORD = 'record-'
const MILESTONE = 'milestone-'

// A record shown as news is not news in any other session that day, nor a
// milestone ever again.
async function announce($: EngineInterface, id: string, now: number): Promise<void> {
  await changeLedger($, ledger => {
    if (id.startsWith(MILESTONE)) {
      const key = id.slice(MILESTONE.length)

      return { ...ledger, milestones: { ...ledger.milestones, [key]: ledger.total[key] ?? 0 } }
    }

    const key = id.slice(RECORD.length)
    const best = ledger.best[key]

    return best === undefined ? ledger : { ...ledger, best: { ...ledger.best, [key]: { ...best, announced: dayOf(now) } } }
  })
}

// Whether a song has the place. The fact it took it from goes: what was true
// before the song need not be true after it.
async function isSongOn($: EngineInterface): Promise<boolean> {
  if ((await read($, track))?.isPlaying !== true) return false
  if ((await read($, fact)) !== null) await update($, fact, () => null)

  return true
}

// The next fact. One that is not due only fills an empty place.
async function tick($: EngineInterface, isDue: boolean): Promise<void> {
  if (isBusy) return

  isBusy = true

  try {
    if (await isSongOn($)) return
    if (!isDue && (await read($, fact)) !== null) return

    const now = await $.clock.now()
    const ledger = await readLedger($)
    // Asked for each time: /clear and /resume go on under another id.
    const session = await $.session.id().catch(() => 'session')
    const facts = [...triviaFacts(now), ...(ledger === null ? [] : countedFacts(ledger, now, session))]
    const lookups = new Map<string, Start>(LOOKUPS.map(l => [l.id, () => findFact($, l.id, now)]))
    const pool = [...facts, ...LOOKUPS].map(({ id, kind }) => ({ id, kind }))
    const passed: string[] = []
    const found = await firstText(
      $,
      order(pool, turn, now, Math.random),
      new Map(facts.map(f => [f.id, f.text])),
      lookups,
      passed,
    )

    turn.count += 1
    turn.passed = [...turn.passed, ...passed.map(id => ({ id, at: now }))].slice(-KEPT)

    // A song may have begun during a slow lookup.
    if (found === null || (await isSongOn($))) return

    const kind = pool.find(f => f.id === found.id)?.kind ?? 'trivia'

    turn.shown = [...turn.shown, { id: found.id, at: now }].slice(-KEPT)
    await update($, fact, () => ({ kind, text: found.text }))

    if (kind === 'now' && (found.id.startsWith(RECORD) || found.id.startsWith(MILESTONE))) await announce($, found.id, now)
  } catch {
    // The fact is a nicety: nothing here may reach the session.
  } finally {
    isBusy = false
  }
}

// A session starts over: the facts shown, the lookups, the timer.
export async function resetFacts($: EngineInterface): Promise<void> {
  timer?.cancel()
  timer = undefined
  turn = { count: 0, shown: [], passed: [] }
  pending.clear()
  resetLookups()
  await update($, fact, () => null)
}

// One timer for the session, however often this is called. The first fact does
// not wait for it, but for `ready` (the first look at Spotify).
export function startFacts($: EngineInterface, ready: Promise<void> = Promise.resolve()): void {
  if (timer !== undefined) return

  timer = $.clock.every(FACT_MS, () => {
    noteBeat()
    void tick($, true)
  })
  void ready.then(() => tick($, false))
}

// Spotify was asked: a song that began clears the fact, and one that stopped
// makes room for a new one at once.
export async function followSong($: EngineInterface): Promise<void> {
  if (timer !== undefined) await tick($, false)
}
