import { expect, mock, test } from 'claude-code/testing'

import { countedFacts, triviaFacts } from '../hooks/facts'
import type { Kind } from '../hooks/facts'
import { FACT_MS, firstText, order } from '../hooks/rotate'
import type { Start, Turn } from '../hooks/rotate'
import { dayOf, freshLedger } from '../hooks/tally'
import type { Ledger } from '../hooks/tally'

// 4 December 2026, 15:00, local time.
const NOW = new Date(2026, 11, 4, 15).getTime()
const MIN = 60_000

// A small deterministic random source.
const seeded = (seed: number) => () => {
  seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296

  return seed / 4_294_967_296
}

const make = (kind: Kind, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${kind}-${i}`, kind }))

// Plays `turns` turns FACT_MS apart over a pool; each shows the first id.
const play = (
  pool: { id: string; kind: Kind }[],
  turns: number,
  random = seeded(7),
  silent = new Set<string>(),
  from = NOW,
) => {
  const turn: Turn = { count: 0, shown: [], passed: [] }
  const shown: string[] = []

  for (let i = 0; i < turns; i++) {
    const at = from + i * FACT_MS
    // Each id is tried in order, as the timer does; a silent one gives no text.
    const tried = order(pool, turn, at, random)
    const id = tried.find(t => !silent.has(t))

    turn.count += 1
    turn.passed.push(...tried.slice(0, id === undefined ? tried.length : tried.indexOf(id)).map(t => ({ id: t, at })))

    if (id !== undefined) {
      turn.shown.push({ id, at })
      shown.push(id)
    }
  }

  return shown
}

test('what needs the user shows once in ten minutes, and about two in three of the rest are the own numbers', () => {
  const pool = [...make('needs', 1), ...make('mine', 25), ...make('trivia', 10)]
  const shown = play(pool, 30)
  const rest = shown.filter(id => !id.startsWith('needs'))

  expect(shown.filter(id => id.startsWith('needs'))).toHaveLength(1)
  expect(rest).toHaveLength(29)

  const mine = rest.filter(id => id.startsWith('mine')).length

  expect(mine).toBeGreaterThanOrEqual(15)
  expect(mine).toBeLessThanOrEqual(23)
})

test('facts with nothing to say have had their turn: nothing repeats before the rest have shown', () => {
  const mine = make('mine', 10)
  const silent = new Set(mine.slice(0, 4).map(f => f.id))
  const talking = mine.slice(4).map(f => f.id)
  // Only the user's own numbers, so that every turn is one of the ten.
  const shown = play(mine, 120, seeded(3), silent)

  expect(shown).toHaveLength(120)
  expect(shown.some(id => silent.has(id))).toBe(false)

  for (let round = 0; round < 20; round++) {
    expect(new Set(shown.slice(round * 6, round * 6 + 6))).toEqual(new Set(talking))
  }

  for (let i = 1; i < shown.length; i++) expect(shown[i]).not.toBe(shown[i - 1])
})

// An hour of turns over the real trivia and a few numbers of the user's own.
for (const own of [['streak'], ['git-lines', 'git-language', 'git-last', 'git-deepest']]) {
  test(`with ${own.length} of the user's own numbers, none fills the band`, () => {
    const pool = [
      ...triviaFacts(NOW).map(({ id, kind }) => ({ id, kind })),
      ...own.map(id => ({ id, kind: 'mine' as const })),
    ]

    for (let seed = 1; seed <= 20; seed++) {
      const shown = play(pool, 180, seeded(seed))

      expect(shown).toHaveLength(180)

      for (const id of own) {
        const times = shown.filter(s => s === id).length

        expect(times).toBeGreaterThanOrEqual(4)
        expect(times).toBeLessThanOrEqual(6)
      }

      for (let i = 1; i < shown.length; i++) expect(shown[i]).not.toBe(shown[i - 1])
    }
  })
}

test('a lookup with nothing to say is not asked again for ten minutes while trivia has something', () => {
  const pool = [...make('trivia', 5), ...make('mine', 1)]
  const turn: Turn = { count: 0, shown: [], passed: [{ id: 'mine-0', at: NOW }] }

  for (let seed = 1; seed <= 20; seed++) expect(order(pool, turn, NOW + 9 * MIN, seeded(seed)).at(-1)).toBe('mine-0')

  expect(order(pool, turn, NOW + 10 * MIN, () => 0)[0]).toBe('mine-0')
})

test('what needs the user shows again once ten minutes have passed', () => {
  const pool = [...make('needs', 1), ...make('trivia', 5)]

  expect(play(pool, 60).filter(id => id.startsWith('needs'))).toHaveLength(2)
})

test('with no facts of the user\'s own, every turn still shows something', () => {
  const shown = play(make('trivia', 6), 40)

  expect(shown).toHaveLength(40)
  expect(shown.every(id => id.startsWith('trivia'))).toBe(true)
})

test('no fact comes back until the others of its kind have had their turn', () => {
  const shown = play(make('trivia', 8), 24)

  for (let round = 0; round < 3; round++) {
    expect(new Set(shown.slice(round * 8, round * 8 + 8)).size).toBe(8)
  }
})

test('news is first in the next turn, once', () => {
  const pool = [...make('trivia', 5), { id: 'record-streak', kind: 'now' as const }]
  const turn: Turn = { count: 0, shown: [], passed: [] }

  expect(order(pool, turn, NOW, seeded(1))[0]).toBe('record-streak')

  turn.shown.push({ id: 'record-streak', at: NOW })
  turn.count += 1

  expect(order(pool, turn, NOW + FACT_MS, seeded(1))).not.toContain('record-streak')
})

test('what needs the user goes ahead of news when both are due', () => {
  const pool = [...make('trivia', 5), ...make('needs', 1), { id: 'record-streak', kind: 'now' as const }]

  expect(order(pool, { count: 2, shown: [], passed: [] }, NOW, seeded(1)).slice(0, 2)).toEqual(['needs-0', 'record-streak'])
  expect(order(pool, { count: 3, shown: [], passed: [] }, NOW, seeded(1))[0]).toBe('record-streak')
})

test('the fact that showed last is not tried, whatever its kind', () => {
  const pool = [...make('trivia', 3), ...make('needs', 1)]
  const turn: Turn = { count: 2, shown: [{ id: 'needs-0', at: NOW }], passed: [] }

  // Eleven minutes of music: the fact is due again, and was the last to show.
  expect(order(pool, turn, NOW + 11 * MIN, seeded(1))).not.toContain('needs-0')
})

test('facts of the minute come at least fifteen minutes apart', () => {
  const pool = [...make('trivia', 5), { id: 'minute-1234', kind: 'now' as const }]
  const shown = [{ id: 'minute-1234', at: NOW }, { id: 'trivia-0', at: NOW + FACT_MS }]
  const turn: Turn = { count: 0, shown, passed: [] }

  expect(order(pool, turn, NOW + 5 * MIN, seeded(1))).not.toContain('minute-1234')
  expect(order(pool, turn, NOW + 14 * MIN, seeded(1))).not.toContain('minute-1234')
  expect(order(pool, turn, NOW + 15 * MIN, seeded(1))[0]).toBe('minute-1234')
})

test('a lookup that gives null is skipped in favour of the next id, in the same turn', async () => {
  const asked: string[] = []
  const start = (id: string, text: string | null): [string, Start] => [
    id,
    async () => {
      asked.push(id)

      return text
    },
  ]
  const $ = { clock: { after: () => ({ cancel: () => {} }) } } as never
  const lookups = new Map([start('git-a', null), start('git-b', 'Three branches here')])
  const passed: string[] = []
  const found = await firstText($, ['git-a', 'trivia-x', 'git-b'], new Map([['trivia-x', 'A fact']]), lookups, passed)

  expect(found).toEqual({ id: 'trivia-x', text: 'A fact' })
  expect(passed).toEqual(['git-a'])
  expect(asked).toEqual(['git-a'])

  const second = await firstText($, ['git-a', 'git-b'], new Map(), lookups)

  expect(second).toEqual({ id: 'git-b', text: 'Three branches here' })
})

test('a lookup that is slow loses its turn, keeps running, and is not started twice', async () => {
  let release: (text: string) => void = () => {}
  let fire: () => void = () => {}
  let starts = 0
  const slow: Start = () => {
    starts += 1

    return new Promise(resolve => {
      release = resolve
    })
  }
  const $ = {
    clock: {
      after: (_: number, fn: () => void) => {
        fire = fn

        return { cancel: () => {} }
      },
    },
  } as never
  const lookups = new Map([['gh-slow', slow]])
  const texts = new Map([['trivia-x', 'A fact']])
  const passed: string[] = []
  const first = firstText($, ['gh-slow', 'trivia-x'], texts, lookups, passed)

  fire()

  expect(await first).toEqual({ id: 'trivia-x', text: 'A fact' })
  // It has said nothing yet: it is asked again in the next turn.
  expect(passed).toEqual([])

  // Still running: the next turn does not start it again.
  expect(await firstText($, ['gh-slow', 'trivia-x'], texts, lookups)).toEqual({ id: 'trivia-x', text: 'A fact' })
  expect(starts).toBe(1)

  // Once it has answered, it is asked again, and gives its text.
  release('2 pull requests need you')
  await Promise.resolve()
  await Promise.resolve()
  release = () => {}

  const third = firstText($, ['gh-slow'], texts, lookups)

  expect(starts).toBe(2)
  release('2 pull requests need you')
  expect(await third).toEqual({ id: 'gh-slow', text: '2 pull requests need you' })
})

// ---- the band ----

const BAND = {
  plugin: 'context-band',
  component: 'AbovePrompt',
  surface: 'desktop',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 140,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const TRIVIA = triviaFacts(NOW).map(f => f.text)

// Boots a session whose Spotify answers `spotify` ('' for none), and returns
// the clock and the commands run.
const boot = async (
  $: any,
  on: any,
  { spotify, surfaces, now = NOW }: { spotify: string; surfaces: string[]; now?: number },
) => {
  const clock = mock.clock(on, { now })
  const commands: string[][] = []
  const player = { says: spotify }

  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.authorize', () => ({ value: { handle: 'h', kind: 'bearer' } }))
  on('session.surfaces', () => ({ value: surfaces }))
  on('session.id', () => ({ value: 'me' }))
  on('session.cwd', () => ({ value: '/work/project' }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens: 50_000, window: 200_000, percent: 25 }, rateLimits: [] },
  }))
  on('store.get', () => ({ value: undefined, version: 0 }))
  on('store.set', () => ({ value: { isSet: true, version: 1 } }))
  on('fs.list', () => ({ value: [] }))
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => {
    commands.push([...e.argv])

    return e.argv[0] === 'osascript'
      ? { value: { exitCode: 0, stdout: player.says, stderr: '', isStdoutTruncated: false } }
      : { value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()

  return { clock, commands, player }
}

const bandText = async ($: any) => {
  const ui = await $.ui.mount(BAND)
  const texts = (await ui.findAll({ type: 'Text' })).map((t: { text: string }) => t.text)

  await ui.unmount()

  return texts.join('|')
}

const showsTrivia = (text: string) => TRIVIA.some(t => text.includes(t))

test('a playing song shows as before, and no fact', async ($, on) => {
  const { commands } = await boot($, on, { spotify: 'playing\tBlue Monday\tNew Order', surfaces: ['desktop'] })
  const text = await bandText($)

  expect(text).toContain('♫ ')
  expect(text).toContain('Blue Monday')
  expect(showsTrivia(text)).toBe(false)
  // Nothing was looked up while the song plays.
  expect(commands.filter(c => c[0] === 'git' || c[0] === 'gh')).toEqual([])
})

test('a paused song gives way to a fact, with no pause sign', async ($, on) => {
  await boot($, on, { spotify: 'paused\tBlue Monday\tNew Order', surfaces: ['desktop'] })
  const text = await bandText($)

  expect(text).toContain('✱ ')
  expect(text).not.toContain('⏸')
  expect(text).not.toContain('Blue Monday')
  expect(showsTrivia(text)).toBe(true)
})

test('with no Spotify the fact shows, and the next one comes 20 seconds later', async ($, on) => {
  const { clock } = await boot($, on, { spotify: '', surfaces: ['desktop'] })
  const seen = new Set<string>()

  for (let i = 0; i < 8; i++) {
    const text = await bandText($)

    expect(showsTrivia(text)).toBe(true)
    seen.add(TRIVIA.find(t => text.includes(t)) ?? '')
    await clock.advance(FACT_MS)
  }

  expect(seen.size).toBeGreaterThan(1)
})

test('when a song stops a new fact shows at once, not the one from before it', async ($, on) => {
  const { clock, player } = await boot($, on, {
    spotify: '',
    surfaces: ['desktop'],
    now: new Date(2026, 11, 4, 12, 34).getTime(),
  })

  expect(await bandText($)).toContain('12:34, all in a row')

  player.says = 'playing\tBlue Monday\tNew Order'
  await clock.advance(2 * 60 * MIN)
  expect(await bandText($)).toContain('Blue Monday')

  // Spotify is asked every 5 seconds: nothing waits for the next fact's turn.
  player.says = 'paused\tBlue Monday\tNew Order'
  await clock.advance(5_000)

  const text = await bandText($)

  expect(text).not.toContain('12:34')
  expect(triviaFacts(clock.now()).some(f => text.includes(f.text))).toBe(true)
})

test('a fact stays for its 20 seconds, however often Spotify is asked', async ($, on) => {
  const { clock } = await boot($, on, { spotify: '', surfaces: ['desktop'] })
  const first = await bandText($)

  await clock.advance(15_000)
  expect(await bandText($)).toBe(first)
  await clock.advance(5_000)
  expect(await bandText($)).not.toBe(first)
})

test('a terminal session shows neither, and starts no timer', async ($, on) => {
  const { clock, commands } = await boot($, on, { spotify: 'paused\tBlue Monday\tNew Order', surfaces: ['terminal'] })

  await clock.advance(5 * FACT_MS)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect(await ui.findAll({ type: 'Text' })).toEqual([])
  await ui.unmount()
  expect(commands).toEqual([])
})

// ---- records announced ----

const memoryStore = (on: any, entries: Record<string, unknown>) => {
  const held = new Map<string, { value: unknown; version: number }>(
    Object.entries(entries).map(([k, value]) => [k, { value, version: 1 }]),
  )

  on('store.get', (_: unknown, e: { key: string; isVersioned?: true }) => {
    const entry = held.get(e.key)

    return { value: entry?.value, ...(e.isVersioned ? { version: entry?.version ?? 0 } : {}) }
  })
  on('store.set', (_: unknown, e: { key: string; value: unknown; ifVersion?: number }) => {
    const version = held.get(e.key)?.version ?? 0

    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }

    held.set(e.key, { value: e.value, version: version + 1 })

    return { value: { isSet: true, version: version + 1 } }
  })

  return held
}

// A session in an app over a saved record.
const bootOver = async ($: any, on: any, saved: Ledger) => {
  const clock = mock.clock(on, { now: NOW })
  const held = memoryStore(on, { facts: saved })

  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.authorize', () => ({ value: { handle: 'h', kind: 'bearer' } }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('session.id', () => ({ value: 'me' }))
  on('session.cwd', () => ({ value: '/work/project' }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens: 1, window: 200_000, percent: 1 }, rateLimits: [] },
  }))
  on('fs.list', () => ({ value: [] }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))

  const start = async () => {
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await clock.settle()
  }

  return { clock, start, ledger: () => held.get('facts')?.value as Ledger }
}

test('a record shown as news is saved as announced today, and is news no more, here or in a new session', async ($, on) => {
  const { clock, start, ledger } = await bootOver($, on, {
    ...freshLedger(NOW - 10 * 86_400_000),
    best: { editLines: { value: 40, at: NOW - MIN, announced: '' } },
  })
  const kindOfRecord = () => countedFacts(ledger(), NOW, 'me').find(f => f.id === 'record-editLines')?.kind

  expect(kindOfRecord()).toBe('now')
  await start()

  // The record took the first turn, and today is saved as its day.
  expect(await bandText($)).toContain('Biggest single edit yet: 40 lines')
  expect(ledger().best.editLines?.announced).toBe(dayOf(NOW))
  expect(kindOfRecord()).toBe('mine')

  // This session: it does not come back as news.
  await clock.advance(FACT_MS)
  expect(ledger().best.editLines?.announced).toBe(dayOf(NOW))

  // A new session: nothing announces it again.
  await start()
  expect(kindOfRecord()).toBe('mine')
})

test('a milestone is announced once on this computer', async ($, on) => {
  const { start, ledger } = await bootOver($, on, {
    ...freshLedger(NOW - 10 * 86_400_000),
    total: { prompts: 100 },
    days: [{ date: dayOf(NOW), minutes: '', sums: { prompts: 4 }, tops: {}, names: {} }],
  })

  await start()
  expect(await bandText($)).toContain('Prompt 100 since the crab came')
  expect(ledger().milestones).toEqual({ prompts: 100 })

  await start()
  expect(await bandText($)).not.toContain('Prompt 100')
})
