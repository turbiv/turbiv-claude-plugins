import { expect, test } from 'claude-code/testing'

import { clip, countedFacts, triviaFacts } from '../hooks/facts'
import type { Fact } from '../hooks/facts'
import { dayOf, freshLedger } from '../hooks/tally'
import type { Day, Ledger } from '../hooks/tally'

// Local times, as the band reads days.
const at = (y: number, mo: number, d: number, h = 12, mi = 0): number => new Date(y, mo - 1, d, h, mi).getTime()
const MIN = 60_000
const NOW = at(2026, 12, 4, 15)

const day = (when: number, part: Partial<Day> = {}): Day => ({
  date: dayOf(when),
  minutes: '',
  sums: {},
  tops: {},
  names: {},
  ...part,
})

const ledger = (part: Partial<Ledger> = {}): Ledger => ({ ...freshLedger(at(2026, 11, 1)), ...part })
const withToday = (part: Partial<Day>): Ledger => ledger({ days: [day(NOW, part)] })
const find = (facts: Fact[], id: string): Fact | undefined => facts.find(f => f.id === id)

test('14 prompts today give no prompt fact; 15 do', () => {
  expect(find(countedFacts(withToday({ sums: { prompts: 14 } }), NOW, 's'), 'prompts')).toBeUndefined()
  expect(find(countedFacts(withToday({ sums: { prompts: 15 } }), NOW, 's'), 'prompts')?.text).toBe(
    'You sent 15 prompts today',
  )
})

test('an empty record gives no counted facts, and never a 0', () => {
  expect(countedFacts(freshLedger(NOW), NOW, 's')).toEqual([])

  const zeros = withToday({
    sums: { prompts: 0, tools: 0, added: 0, removed: 0, sorry: 0 },
    tops: { turnMs: 0 },
    names: { tools: { Bash: 0 } },
  })

  for (const f of countedFacts(zeros, NOW, 's')) expect(f.text).not.toMatch(/(^|[^\d,.])0(?!\d)/)
})

test('other sessions waiting are counted, this one is not', () => {
  const live = { s: { seen: NOW, waiting: true }, t: { seen: NOW - MIN, waiting: true }, u: { seen: NOW, waiting: false } }
  const one = find(countedFacts(ledger({ live }), NOW, 's'), 'others-wait')

  expect(one).toEqual({ id: 'others-wait', kind: 'needs', text: '1 other session waits for your answer' })

  const two = { ...live, v: { seen: NOW, waiting: true } }

  expect(find(countedFacts(ledger({ live: two }), NOW, 's'), 'others-wait')?.text).toBe(
    '2 other sessions wait for your answer',
  )

  // A note older than 30 minutes is ignored.
  const old = { t: { seen: NOW - 31 * MIN, waiting: true } }

  expect(find(countedFacts(ledger({ live: old }), NOW, 's'), 'others-wait')).toBeUndefined()
})

test('a record is news only after a week of use', () => {
  const since = at(2026, 12, 1)
  const best = (d: number) => ({ editLines: { value: 640, at: at(2026, 12, d), announced: '' } })

  const early = countedFacts(ledger({ since: dayOf(since), best: best(4) }), at(2026, 12, 4), 's')
  const late = countedFacts(ledger({ since: dayOf(since), best: best(9) }), at(2026, 12, 9), 's')

  expect(find(early, 'record-editLines')).toBeUndefined()
  expect(find(late, 'record-editLines')).toEqual({
    id: 'record-editLines',
    kind: 'now',
    text: 'Biggest single edit yet: 640 lines',
  })
})

test('a record announced today is an ordinary fact, and the busiest day is only news', () => {
  const l = ledger({
    best: {
      editLines: { value: 640, at: NOW, announced: dayOf(NOW) },
      busyDay: { value: 302, at: NOW, announced: dayOf(NOW) },
    },
  })
  const facts = countedFacts(l, NOW, 's')

  expect(find(facts, 'record-editLines')?.kind).toBe('mine')
  expect(find(facts, 'record-busyDay')).toBeUndefined()

  const fresh = ledger({ best: { busyDay: { value: 302, at: NOW, announced: '' } } })

  expect(find(countedFacts(fresh, NOW, 's'), 'record-busyDay')).toMatchObject({ kind: 'now', text: 'Busiest day yet: 5h 2m' })
})

test('a milestone is news only while the total is exactly the round number', () => {
  const days = [day(NOW, { sums: { prompts: 1 } })]
  const text = (n: number) => find(countedFacts(ledger({ days, total: { prompts: n } }), NOW, 's'), 'milestone-prompts')

  expect(text(1_000)).toEqual({ id: 'milestone-prompts', kind: 'now', text: 'Prompt 1,000 since the crab came' })
  expect(text(1_001)).toBeUndefined()
  expect(text(999)).toBeUndefined()
  expect(text(250)?.kind).toBe('now')
  expect(text(2_500)?.kind).toBe('now')
  expect(text(300)).toBeUndefined()
})

test('a milestone needs a prompt or a thank-you today, and is announced once', () => {
  const total = { prompts: 250, thanks: 100 }
  const ids = (sums: Record<string, number>, milestones: Record<string, number> = {}) =>
    countedFacts(ledger({ days: [day(NOW, { sums })], total, milestones }), NOW, 's')
      .map(f => f.id)
      .filter(id => id.startsWith('milestone-'))

  expect(ids({})).toEqual([])
  expect(ids({ prompts: 1 })).toEqual(['milestone-prompts'])
  expect(ids({ prompts: 1, thanks: 1 })).toEqual(['milestone-prompts', 'milestone-thanks'])
  expect(ids({ prompts: 1, thanks: 1 }, { thanks: 100 })).toEqual(['milestone-prompts'])
  // The one before it says nothing of this one.
  expect(ids({ prompts: 1 }, { prompts: 100 })).toEqual(['milestone-prompts'])
})

test('sessions just before a round number say how many are left', () => {
  const text = (n: number) => find(countedFacts(ledger({ total: { sessions: n } }), NOW, 's'), 'sessions-near')?.text

  expect(text(497)).toBe('3 more sessions with the crab make 500')
  expect(text(499)).toBe('1 more session with the crab makes 500')
  expect(text(496)).toBeUndefined()
  expect(text(500)).toBeUndefined()
})

test('days in a row and the work of today read with real numbers', () => {
  const used = [2, 3, 4].map(d => dayOf(at(2026, 12, d)))
  const l = ledger({
    used,
    days: [
      day(NOW, {
        minutes: '',
        sums: { added: 412, removed: 98, sorry: 2, please: 6, reads: 1_214 },
        tops: { turnMs: 38 * MIN, sessionsAtOnce: 4 },
        names: { tools: { Bash: 212, Edit: 9 }, files: { 'register.tsx': 17, 'a.ts': 3 } },
      }),
    ],
  })
  const texts = Object.fromEntries(countedFacts(l, NOW, 's').map(f => [f.id, f.text]))

  expect(texts.streak).toBe('3 days in a row')
  expect(texts.lines).toBe('+412 −98')
  expect(texts['longest-turn']).toBe('Longest turn today: 38m')
  expect(texts['top-tool']).toBe('Top tool today: Bash, 212 times')
  expect(texts['top-file']).toBe('Most edited today: register.tsx, 17 times')
  expect(texts.sorry).toBe('Claude said sorry twice today')
  expect(texts.please).toBe('You said please 6 times today')
  expect(texts.reads).toBe('Claude opened files 1,214 times today')
  expect(texts['peak-sessions']).toBe("Today's peak: 4 sessions at once")
})

test('lines changed show only the sides above 0', () => {
  const text = (added: number, removed: number) =>
    find(countedFacts(withToday({ sums: { added, removed } }), NOW, 's'), 'lines')?.text

  expect(text(150, 0)).toBe('+150')
  expect(text(0, 150)).toBe('\u2212150')
  expect(text(60, 40)).toBe('+60 \u221240')
  expect(text(99, 0)).toBeUndefined()
})

test('a long file name is cut, not the end of the fact', () => {
  const name = `${'x'.repeat(60)}.tsx`
  const l = withToday({ names: { files: { [name]: 17 } } })
  const text = find(countedFacts(l, NOW, 's'), 'top-file')?.text ?? ''

  expect([...text].length).toBeLessThanOrEqual(45)
  expect(text).toContain('…, 17 times')
})

test('three hours without a break show while the stretch goes on', () => {
  const l = ledger({ stretchFrom: NOW - 3.5 * 60 * MIN, lastPrompt: { at: NOW - 5 * MIN, session: 's' } })

  expect(find(countedFacts(l, NOW, 's'), 'no-break')?.text).toBe('3 hours without a break')

  const over = { ...l, lastPrompt: { at: NOW - 31 * MIN, session: 's' } }

  expect(find(countedFacts(over, NOW, 's'), 'no-break')).toBeUndefined()
  expect(find(countedFacts({ ...l, stretchFrom: NOW - 90 * MIN }, NOW, 's'), 'no-break')).toBeUndefined()
})

test('comparisons need seven earlier days with a prompt', () => {
  const earlier = (n: number, sums: Day['sums']) =>
    Array.from({ length: n }, (_, i) => day(at(2026, 11, 20 + i), { sums }))
  const today = day(NOW, { sums: { prompts: 5, promptWords: 500 } })
  const usual = { prompts: 5, promptWords: 100 }

  const six = countedFacts(ledger({ days: [...earlier(6, usual), today] }), NOW, 's')
  const seven = countedFacts(ledger({ days: [...earlier(7, usual), today] }), NOW, 's')

  expect(find(six, 'prompts-longer')).toBeUndefined()
  expect(find(seven, 'prompts-longer')?.text).toBe('Your prompts are longer than usual')

  const alike = day(NOW, { sums: { prompts: 5, promptWords: 110 } })

  expect(find(countedFacts(ledger({ days: [...earlier(7, usual), alike] }), NOW, 's'), 'prompts-longer')).toBeUndefined()
})

test('twice as busy as last week compares the same weekday', () => {
  const hex = (minutes: number) => 'f'.repeat(Math.floor(minutes / 4)).padEnd(360, '0')
  const earlier = Array.from({ length: 7 }, (_, i) => day(at(2026, 11, 20 + i), { sums: { prompts: 3 } }))
  const lastWeek = day(at(2026, 11, 27), { sums: { prompts: 3 }, minutes: hex(60) })
  const base = earlier.filter(d => d.date !== lastWeek.date)
  const yes = ledger({ days: [...base, lastWeek, day(NOW, { sums: { prompts: 3 }, minutes: hex(120) })] })
  const no = ledger({ days: [...base, lastWeek, day(NOW, { sums: { prompts: 3 }, minutes: hex(100) })] })

  expect(find(countedFacts(yes, NOW, 's'), 'twice-as-busy')?.text).toBe('Twice as busy as last Friday')
  expect(find(countedFacts(no, NOW, 's'), 'twice-as-busy')).toBeUndefined()
})

test('no two counted facts share an id, and none is over 45 characters', () => {
  const sums = Object.fromEntries(
    [
      'prompts', 'added', 'removed', 'subagents', 'reads', 'created', 'firstOption', 'sorry', 'please', 'sessions', 'hops',
      'subagentMs', 'subagentReads', 'tokens',
    ].map(k => [k, 1_234_567]),
  )
  const best = Object.fromEntries(
    ['filesInTurn', 'toolsInTurn', 'toolsInMinute', 'promptsInSession', 'editLines', 'promptWords', 'editsInRow', 'questionsInPrompt', 'answerWords', 'busyDay'].map(k => [
      k,
      { value: 1_234_567, at: NOW, announced: '' },
    ]),
  )
  const l = ledger({
    since: '2026-01-01',
    best,
    total: { prompts: 1_000, thanks: 100, sessions: 498 },
    used: [2, 3, 4].map(d => dayOf(at(2026, 12, d))),
    days: [
      day(NOW, {
        sums,
        tops: { turnMs: 9e9, subagentMs: 9e9, backgroundMs: 9e9, sessionsAtOnce: 12 },
        names: { tools: { [`mcp__${'a'.repeat(80)}`]: 999 }, files: { 'b.ts': 99 } },
      }),
    ],
    live: { t: { seen: NOW, waiting: true } },
    stretchFrom: NOW - 5 * 60 * MIN,
    lastPrompt: { at: NOW, session: 's' },
  })
  const facts = countedFacts(l, NOW, 's')

  expect(facts.length).toBeGreaterThan(30)
  expect(new Set(facts.map(f => f.id)).size).toBe(facts.length)

  for (const f of facts) expect([...f.text].length).toBeLessThanOrEqual(45)
})

test('clip keeps 45 characters and marks the cut', () => {
  expect(clip('short')).toBe('short')
  expect(clip('x'.repeat(45))).toBe('x'.repeat(45))
  expect([...clip('x'.repeat(46))]).toHaveLength(45)
  expect(clip('x'.repeat(46)).endsWith('…')).toBe(true)
})

// ---- the clock and the calendar ----

const idsAt = (when: number): string[] => triviaFacts(when).map(f => f.id)

test('every hour of 2027 and 2028 gives short, distinct facts', () => {
  // Fixed trivia is 32, and four more are always true (the year so far, the
  // moon, the seconds, the animal of the year) unless the moon is new.
  let least = Infinity

  for (let when = at(2027, 1, 1, 0); when < at(2029, 1, 1, 0); when += 3_600_000) {
    const facts = triviaFacts(when)

    least = Math.min(least, facts.length)
    expect(new Set(facts.map(f => f.id)).size).toBe(facts.length)

    for (const f of facts) {
      if ([...f.text].length > 45) throw new Error(`${f.id}: ${f.text}`)
    }
  }

  expect(least).toBeGreaterThanOrEqual(35)
})

test('special minutes are news', () => {
  const at1234 = triviaFacts(at(2027, 5, 10, 12, 34)).find(f => f.id === 'minute-1234')

  expect(at1234).toEqual({ id: 'minute-1234', kind: 'now', text: '12:34, all in a row' })
  expect(idsAt(at(2027, 5, 10, 12, 35))).not.toContain('minute-1234')
  expect(triviaFacts(at(2027, 5, 10, 22, 22)).find(f => f.id === 'minute-four')?.text).toBe('22:22, four of a kind')
  expect(triviaFacts(at(2027, 5, 10, 11, 11)).find(f => f.id === 'minute-four')?.text).toBe('11:11, four of a kind')
  expect(triviaFacts(at(2027, 5, 10, 13, 31)).find(f => f.id === 'minute-backwards')?.text).toBe(
    '13:31 reads the same backwards',
  )
  expect(idsAt(at(2027, 5, 10, 13, 32))).not.toContain('minute-backwards')
})

test('the clock hands overlap in 22 minutes of the day', () => {
  let n = 0

  for (let m = 0; m < 1_440; m++) if (idsAt(at(2027, 5, 10, 0, m)).includes('minute-hands')) n++

  expect(n).toBe(22)
  expect(idsAt(at(2027, 5, 10, 1, 5))).toContain('minute-hands')
  expect(idsAt(at(2027, 5, 10, 12, 0))).toContain('minute-hands')
})

test('date facts show on their dates only', () => {
  const onDays = (id: string, year: number): string[] => {
    const out: string[] = []

    for (let when = at(year, 1, 1); when < at(year + 1, 1, 1); when += 86_400_000) {
      if (idsAt(when).includes(id)) out.push(dayOf(when))
    }

    return out
  }

  expect(onDays('pi-day', 2027)).toEqual(['2027-03-14'])
  expect(onDays('web-birthday', 2027)).toEqual(['2027-03-12'])
  expect(onDays('leap-day', 2028)).toEqual(['2028-02-29'])
  expect(onDays('leap-next', 2028)).toEqual([])
  expect(onDays('new-year', 2027)).toEqual(['2027-01-01'])
  expect(onDays('perihelion', 2027)).toEqual(['2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05'])
  // 13 August 2027 is the only Friday the 13th of that year.
  expect(onDays('friday-13', 2027)).toEqual(['2027-08-13'])
  expect(onDays('friday-13', 2026)).toEqual(['2026-02-13', '2026-03-13', '2026-11-13'])
  expect(onDays('equinox', 2027).length).toBe(1)
  expect(onDays('equinox', 2027)[0]).toMatch(/^2027-03-(19|20|21)$/)
})

test('calendar facts say true things', () => {
  const text = (when: number, id: string) => triviaFacts(when).find(f => f.id === id)?.text

  expect(text(at(2026, 12, 4), 'mondays-left')).toBe('Only 4 Mondays left this year')
  expect(idsAt(at(2026, 12, 28))).not.toContain('mondays-left')
  expect(idsAt(at(2026, 11, 20))).not.toContain('mondays-left')
  expect(text(at(2026, 12, 4), 'leap-next')).toBe('The next leap year is 2028')
  expect(text(at(2027, 3, 12), 'web-birthday')).toBe('The web turns 38 today')
  expect(text(at(2026, 12, 31), 'year-done')).toBe('The year is 99% done')
  expect(text(at(2026, 12, 4), 'chinese-year')).toBe('It is the Year of the Horse')
  expect(text(at(2027, 2, 10), 'chinese-year')).toBe('It is the Year of the Goat')
  expect(text(at(2027, 1, 20), 'chinese-year')).toBe('It is the Year of the Horse')
  expect(text(at(2026, 12, 31), 'date-prime')).toBe("Today's date, 20261231, is a prime number")
  expect(text(at(2026, 12, 4), 'date-prime')).toBeUndefined()
  expect(text(at(2026, 12, 4), 'seconds')).toMatch(/^1\.[0-9] billion seconds since 1970$/)
})

test('the top tool is one with a name to read', () => {
  const top = (tools: Record<string, number>) =>
    find(countedFacts(withToday({ names: { tools } }), NOW, 's'), 'top-tool')?.text

  expect(top({ mcp__0a1b2c3d__list: 212, Bash: 60 })).toBe('Top tool today: Bash, 60 times')
  expect(top({ mcp__0a1b2c3d__list: 212 })).toBeUndefined()
})

test('the best streak shows only when it is longer than the one that runs', () => {
  const ids = (days: number[]) =>
    countedFacts(ledger({ used: days.map(d => dayOf(at(2026, 11, d))) }), at(2026, 11, 30), 's').map(f => f.id)

  expect(ids([27, 28, 29, 30])).toContain('streak')
  expect(ids([27, 28, 29, 30])).not.toContain('best-streak')
  expect(ids([10, 11, 12, 13, 14, 28, 29, 30])).toContain('best-streak')
})

test('the moon is lit by the phase of the day', () => {
  const lit = (when: number) => Number(/(\d+)%/.exec(triviaFacts(when).find(f => f.id === 'moon')?.text ?? '')?.[1])

  // Full moon 2026-12-24 01:28 UTC; new moon 2026-12-09 23:52 UTC.
  expect(lit(Date.UTC(2026, 11, 24, 1))).toBeGreaterThanOrEqual(98)
  expect(lit(Date.UTC(2026, 11, 17, 5))).toBeGreaterThan(40)
  expect(lit(Date.UTC(2026, 11, 17, 5))).toBeLessThan(60)
  expect(idsAt(Date.UTC(2026, 11, 24, 12))).toContain('full-moon')
  expect(idsAt(Date.UTC(2026, 11, 20, 12))).not.toContain('full-moon')
})

test('the weekend and Friday', () => {
  expect(triviaFacts(at(2026, 12, 4, 19)).find(f => f.id === 'weekend')?.text).toBe('The weekend starts in 5 hours')
  expect(triviaFacts(at(2026, 12, 4, 23, 30)).find(f => f.id === 'weekend')?.text).toBe('The weekend starts in 1 hour')
  expect(idsAt(at(2026, 12, 3, 19))).not.toContain('weekend')
})

test('each full moon shows on one local day', () => {
  const days: number[] = []

  for (let d = new Date(2027, 0, 1, 12); d.getFullYear() < 2029; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12)) {
    if (idsAt(d.getTime()).includes('full-moon')) days.push(Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000))
  }

  expect(days.length === 24 || days.length === 25).toBe(true)

  for (let i = 1; i < days.length; i++) {
    const gap = (days[i] ?? 0) - (days[i - 1] ?? 0)

    expect(gap === 29 || gap === 30).toBe(true)
  }

  // Full moons of 22 January and 22 March 2027, on the local date of the instant.
  for (const full of [Date.UTC(2027, 0, 22, 12, 17), Date.UTC(2027, 2, 22, 10, 44)]) {
    expect(idsAt(full)).toContain('full-moon')
    expect(idsAt(full - 86_400_000)).not.toContain('full-moon')
    expect(idsAt(full + 86_400_000)).not.toContain('full-moon')
  }
})
