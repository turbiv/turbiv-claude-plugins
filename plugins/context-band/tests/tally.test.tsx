import { expect, test } from 'claude-code/testing'

import {
  EMPTY,
  busyMinutes,
  changeLedger,
  dayOf,
  firstFill,
  freshLedger,
  mergeDelta,
  parseLedger,
  readLedger,
  streaks,
  today,
} from '../hooks/tally'
import type { Delta, Ledger } from '../hooks/tally'

// Local times, as the band reads days.
const at = (y: number, mo: number, d: number, h = 0, mi = 0): number => new Date(y, mo - 1, d, h, mi).getTime()
const delta = (part: Partial<Delta>): Delta => ({ ...EMPTY(), ...part })
const MIN = 60_000

test('deltas add sums, keep the larger top and add names, in either order', () => {
  const now = at(2026, 3, 10, 12)
  const a = delta({
    sums: { tools: 3, lines: 10 },
    tops: { turn: 40 },
    names: { tools: { Edit: 2 } },
    busy: [{ from: at(2026, 3, 10, 10), to: at(2026, 3, 10, 10, 30) }],
  })
  const b = delta({
    sums: { tools: 4 },
    tops: { turn: 90 },
    names: { tools: { Edit: 1, Bash: 5 } },
    busy: [{ from: at(2026, 3, 10, 11), to: at(2026, 3, 10, 11, 5) }],
  })
  const base = freshLedger(now)
  const ab = mergeDelta(mergeDelta(base, a, 's1', now), b, 's2', now)
  const ba = mergeDelta(mergeDelta(base, b, 's2', now), a, 's1', now)
  const day = today(ab, now)

  expect(day.sums).toEqual({ tools: 7, lines: 10 })
  expect(day.tops).toEqual({ turn: 90 })
  expect(day.names).toEqual({ tools: { Edit: 3, Bash: 5 } })
  expect(busyMinutes(day)).toBe(35)
  expect(today(ba, now)).toEqual(day)
  expect(ab.total).toEqual({ tools: 7, lines: 10 })
})

test('turns that overlap count their minutes once', () => {
  const now = at(2026, 3, 10, 12)
  const ledger = mergeDelta(
    freshLedger(now),
    delta({
      busy: [
        { from: at(2026, 3, 10, 10), to: at(2026, 3, 10, 10, 30) },
        { from: at(2026, 3, 10, 10, 15), to: at(2026, 3, 10, 10, 45) },
      ],
    }),
    's',
    now,
  )

  expect(busyMinutes(today(ledger, now))).toBe(45)
  expect(today(ledger, now).minutes).toHaveLength(360)
})

test('a turn over midnight puts its minutes on both days', () => {
  const now = at(2026, 3, 11, 0, 10)
  const ledger = mergeDelta(
    freshLedger(now),
    delta({ busy: [{ from: at(2026, 3, 10, 23, 50), to: now }] }),
    's',
    now,
  )

  expect(ledger.days.map(d => [d.date, busyMinutes(d)])).toEqual([
    ['2026-03-10', 10],
    ['2026-03-11', 10],
  ])
  expect(ledger.best.busyDay?.value).toBe(10)
})

test('days in a row: today and five before make six; today may still be to come', () => {
  const now = at(2026, 3, 10, 9)
  const back = (n: number) => dayOf(at(2026, 3, 10 - n, 12))

  expect(streaks([0, 1, 2, 3, 4, 5].map(back), now).current).toBe(6)
  // Yesterday and before, but no prompt yet today: the run still stands.
  expect(streaks([1, 2, 3].map(back), now).current).toBe(3)
  // A gap of one day ends it.
  expect(streaks([0, 1, 3, 4, 5].map(back), now).current).toBe(2)
  expect(streaks([2, 3].map(back), now).current).toBe(0)
  expect(streaks([], now)).toEqual({ current: 0, best: 0 })
  // The best run outlives the gap.
  expect(streaks([0, 1, 3, 4, 5, 6].map(back), now)).toEqual({ current: 2, best: 4 })
})

test('a prompt after a gap over 30 minutes starts a new stretch', () => {
  const first = at(2026, 3, 10, 9)
  const afterFirst = mergeDelta(freshLedger(first), delta({ prompts: [{ at: first }] }), 's', first)

  expect(afterFirst.stretchFrom).toBe(first)
  expect(afterFirst.lastPrompt).toEqual({ at: first, session: 's' })

  const near = first + 29 * MIN
  const kept = mergeDelta(afterFirst, delta({ prompts: [{ at: near }] }), 's', near)

  expect(kept.stretchFrom).toBe(first)
  expect(kept.lastPrompt?.at).toBe(near)

  const far = near + 31 * MIN
  const moved = mergeDelta(kept, delta({ prompts: [{ at: far }] }), 's2', far)

  expect(moved.stretchFrom).toBe(far)
  expect(moved.lastPrompt).toEqual({ at: far, session: 's2' })
  expect(moved.used).toEqual(['2026-03-10'])
})

test("yesterday's file names go, the 61st day pushes the oldest out", () => {
  const yesterday = at(2026, 3, 9, 12)
  const now = at(2026, 3, 10, 12)
  const before = mergeDelta(freshLedger(yesterday), delta({ names: { files: { 'a.ts': 3 }, tools: { Edit: 1 } } }), 's', yesterday)

  expect(today(before, yesterday).names.files).toEqual({ 'a.ts': 3 })

  const after = mergeDelta(before, delta({ names: { files: { 'b.ts': 1 } } }), 's', now)

  expect(after.days[0]?.names).toEqual({ tools: { Edit: 1 } })
  expect(today(after, now).names.files).toEqual({ 'b.ts': 1 })

  let long = freshLedger(now)

  for (let i = 0; i < 61; i++) {
    const t = at(2026, 1, 1 + i, 12)

    long = mergeDelta(long, delta({ sums: { prompts: 1 } }), 's', t)
  }

  expect(long.days).toHaveLength(60)
  expect(long.days[0]?.date).toBe(dayOf(at(2026, 1, 2)))
  expect(long.total.prompts).toBe(61)
})

test('a best only rises, and keeps the day it was announced', () => {
  const now = at(2026, 3, 10, 12)
  const ledger = { ...freshLedger(now), best: { tokens: { value: 50, at: 1, announced: '2026-03-10' } } }
  const lower = mergeDelta(ledger, delta({ best: { tokens: 20 } }), 's', now)
  const higher = mergeDelta(ledger, delta({ best: { tokens: 80, turns: 2 } }), 's', now + 1)

  expect(lower.best.tokens).toEqual({ value: 50, at: 1, announced: '2026-03-10' })
  expect(higher.best.tokens).toEqual({ value: 80, at: now + 1, announced: '2026-03-10' })
  expect(higher.best.turns).toEqual({ value: 2, at: now + 1, announced: '' })
})

test('a name that is __proto__ is only a name', () => {
  const now = at(2026, 3, 10, 12)
  const ledger = mergeDelta(freshLedger(now), delta({ names: { files: JSON.parse('{"__proto__": 2}') } }), 's', now)

  expect(Object.keys(today(ledger, now).names.files ?? {})).toEqual(['__proto__'])
  expect(({} as { polluted?: number }).polluted).toBeUndefined()
})

test('what the store holds is read as data: only a whole record is used', () => {
  const good = mergeDelta(freshLedger(1), delta({ sums: { a: 1 }, busy: [{ from: 1_000, to: 90_000 }] }), 's', 100_000)

  expect(parseLedger(JSON.parse(JSON.stringify(good)))).toEqual(good)

  for (const bad of [undefined, null, [], 'x', 7, { v: 2 }, {}]) expect(parseLedger(bad)).toBeNull()

  const wrong: Record<string, unknown>[] = [
    { since: 5 },
    { days: {} },
    { days: [{ ...good.days[0], minutes: 'zz' }] },
    { days: [{ ...good.days[0], sums: { a: 'x' } }] },
    { total: { a: Number.NaN } },
    { best: { a: { value: 1 } } },
    { used: ['yesterday'] },
    { live: { s: { seen: 1 } } },
    { lastPrompt: { at: 1 } },
    { stretchFrom: '1' },
    { github: { a: { at: 1, text: 5 } } },
  ]

  for (const field of wrong) expect(parseLedger({ ...good, ...field })).toBeNull()
})

// A stand-in for the engine: the plugin's store with versions, kept in memory,
// and a file tree. (The test engine's own `$` has no store of the plugin's.)
// `rival` is another session that writes first, just before the next write.
const engine = (tree: Record<string, { name: string; kind: string; mtimeMs: number }[]> = {}) => {
  const held = { value: undefined as unknown, version: 0 }
  const state = {
    writes: 0,
    rival: null as ((l: Ledger | null) => Ledger) | null,
    held,
  }

  const $ = {
    store: {
      get: async (_key: string, options?: { isVersioned: true }) =>
        options === undefined ? held.value : { value: held.value, version: held.version },
      set: async (_key: string, value: unknown, options?: { ifVersion: number }) => {
        if (state.rival !== null) {
          const make = state.rival

          state.rival = null
          held.value = make(parseLedger(held.value))
          held.version++
        }

        if (options !== undefined && options.ifVersion !== held.version) return { isSet: false, version: held.version }

        state.writes++
        held.value = value
        held.version++

        return { isSet: true, version: held.version }
      },
    },
    env: {
      get: async (name: string) => ({ CLAUDE_CONFIG_DIR: '/cfg', HOME: '/home/me' })[name],
    },
    fs: {
      list: async (path: string) => {
        const found = tree[path]

        if (found === undefined) throw new Error('ENOENT')

        return found.map(f => ({ size: 1, isLink: false, ...f }))
      },
    },
  }

  return { $: $ as any, state }
}

test('a write that loses is made again on what the other session saved', async () => {
  const { $, state } = engine()
  const now = at(2026, 3, 10, 12)

  await changeLedger($, l => mergeDelta(l, delta({ sums: { prompts: 1 } }), 's1', now))
  state.rival = l => mergeDelta(l ?? freshLedger(now), delta({ sums: { prompts: 10 } }), 's2', now)
  await changeLedger($, l => mergeDelta(l, delta({ sums: { prompts: 100 } }), 's1', now))

  expect((await readLedger($))?.total.prompts).toBe(111)
  // The first write, the rival's and the retry; the lost one never landed.
  expect(state.held.version).toBe(3)
  expect(state.writes).toBe(2)
})

test('a change that keeps losing is given up after five tries', async () => {
  const { $, state } = engine()
  let tries = 0

  // Somebody else writes before every one of this change's writes.
  const set = $.store.set

  $.store.set = async (...args: unknown[]) => {
    state.held.version++

    return set(...args)
  }
  await changeLedger($, l => {
    tries++

    return l
  })

  expect(tries).toBe(5)
  expect(state.writes).toBe(0)
})

test('a record written by a newer version is left alone, any other unreadable one is replaced', async () => {
  const newer = { v: 2, days: 'in a shape this version does not know' }
  const a = engine()

  a.state.held.value = newer
  a.state.held.version = 1
  await changeLedger(a.$, l => mergeDelta(l, delta({ sums: { prompts: 1 } }), 's', 1_000))
  expect(a.state.held.value).toBe(newer)
  expect(a.state.writes).toBe(0)

  for (const junk of [{ v: 'x' }, { v: 1, days: 5 }, 'text', { v: 0 }]) {
    const b = engine()

    b.state.held.value = junk
    b.state.held.version = 1
    await changeLedger(b.$, l => mergeDelta(l, delta({ sums: { prompts: 1 } }), 's', 1_000))
    expect((await readLedger(b.$))?.total.prompts).toBe(1)
  }
})

test('a write the store refuses uses up one try, and the next goes on', async () => {
  const { $, state } = engine()
  const set = $.store.set
  let tries = 0
  let refused = 0

  $.store.set = async (...args: unknown[]) => {
    if (refused++ < 2) throw new Error('the lock is busy')

    return set(...args)
  }
  await changeLedger($, l => {
    tries++

    return mergeDelta(l, delta({ sums: { prompts: 1 } }), 's', 1_000)
  })

  expect(tries).toBe(3)
  expect(state.writes).toBe(1)
  expect((await readLedger($))?.total.prompts).toBe(1)

  // Refused every time: five tries, then it gives up without throwing.
  refused = -100
  tries = 0
  await changeLedger($, l => {
    tries++

    return l
  })
  expect(tries).toBe(5)
})

test('a read the store refuses uses up one try too', async () => {
  const { $, state } = engine()
  const get = $.store.get
  let refused = 0

  $.store.get = async (...args: unknown[]) => {
    if (refused++ < 2) throw new Error('the lock is busy')

    return get(...args)
  }
  await changeLedger($, l => mergeDelta(l, delta({ sums: { prompts: 1 } }), 's', 1_000))

  expect(state.writes).toBe(1)
  expect((await readLedger($))?.total.prompts).toBe(1)

  // Refused every time: five tries, then it gives up without throwing.
  let tries = 0

  $.store.get = async () => {
    tries++

    throw new Error('the lock is busy')
  }
  await changeLedger($, l => l)
  expect(tries).toBe(5)
})

test('a record from before milestones were kept is a whole one', () => {
  const { milestones, ...older } = freshLedger(1_000)

  expect(milestones).toEqual({})
  expect(parseLedger(older)).toEqual({ ...older, milestones: {} })
  expect(parseLedger({ ...older, milestones: { prompts: 100 } })?.milestones).toEqual({ prompts: 100 })
  expect(parseLedger({ ...older, milestones: 'x' })).toBeNull()
})

test('a failing store never reaches the session', async () => {
  const $ = {
    store: {
      get: async () => {
        throw new Error('no store')
      },
    },
  } as any

  await changeLedger($, l => l)
  await firstFill($, Date.now())
  expect(await readLedger($)).toBeNull()
})

test('the first fill takes the days of the chat files, once', async () => {
  const file = (name: string, mtimeMs: number) => ({ name, kind: 'file', mtimeMs })
  const { $, state } = engine({
    '/cfg/projects': [
      { name: 'a', kind: 'dir', mtimeMs: 0 },
      { name: 'b', kind: 'dir', mtimeMs: 0 },
      file('stray.jsonl', at(2026, 1, 1)),
    ],
    '/cfg/projects/a': [
      file('1.jsonl', at(2026, 3, 8, 10)),
      file('2.jsonl', at(2026, 3, 9, 10)),
      file('notes.txt', at(2026, 3, 1)),
      { name: 'sub', kind: 'dir', mtimeMs: 0 },
    ],
    '/cfg/projects/b': [file('3.jsonl', at(2026, 3, 9, 20)), file('4.jsonl', at(2026, 3, 10, 8))],
  })
  const now = at(2026, 3, 10, 12)

  await firstFill($, now)

  const ledger = await readLedger($)

  expect(ledger?.used).toEqual(['2026-03-08', '2026-03-09', '2026-03-10'])
  expect(ledger?.since).toBe('2026-03-10')
  expect(state.writes).toBe(1)

  await firstFill($, now)
  expect(state.writes).toBe(1)
})

test('with no folder to read, counting starts from nothing', async () => {
  const { $, state } = engine()

  await firstFill($, at(2026, 3, 10, 12))

  expect((await readLedger($))?.used).toEqual([])
  expect(state.writes).toBe(1)
})
