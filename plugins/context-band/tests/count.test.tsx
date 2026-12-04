import { expect, mock, test } from 'claude-code/testing'

import { parseLedger, today } from '../hooks/tally'
import type { Ledger } from '../hooks/tally'

// 10 March 2026, noon, local time.
const NOW = new Date(2026, 2, 10, 12).getTime()
const MIN = 60_000

type Reply = { result: unknown; isError?: boolean }

// The plugin's store, kept in memory where the test can read it (the test's own
// `$` has no store). `refuse` makes every write fail, as a busy lock does.
const memoryStore = (on: any, entries: Record<string, unknown>) => {
  const held = new Map<string, { value: unknown; version: number }>(
    Object.entries(entries).map(([k, value]) => [k, { value, version: 1 }]),
  )
  const state = { refuse: false, hold: null as Promise<void> | null }

  on('store.get', (_: unknown, e: { key: string; isVersioned?: true }) => {
    const entry = held.get(e.key)

    return { value: entry?.value, ...(e.isVersioned ? { version: entry?.version ?? 0 } : {}) }
  })
  on('store.set', async (_: unknown, e: { key: string; value: unknown; ifVersion?: number }) => {
    await state.hold

    if (state.refuse) throw new Error('the lock is busy')

    const version = held.get(e.key)?.version ?? 0

    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }

    held.set(e.key, { value: e.value, version: version + 1 })

    return { value: { isSet: true, version: version + 1 } }
  })

  return { state, read: (key: string) => held.get(key)?.value }
}

// The plugin's own events, over a store and a clock in memory. A tool call
// answers with what `replies` holds for its id. `surfaces` is the session's
// roster, and `session.id` its id: a test changes both. `during` runs inside
// session.start, where other plugins' start hooks do.
const boot = async (
  $: any,
  on: any,
  {
    isInteractive = true,
    surfaces = ['terminal'] as string[],
    entries = {} as Record<string, unknown>,
    clock = mock.clock(on, { now: NOW }) as { advance: (ms: number) => Promise<void> },
    during = async () => {},
  } = {},
) => {
  const replies = new Map<string, Reply>()
  const session = { id: 'session' }
  const store = memoryStore(on, entries)

  on('session.attach', (_: unknown, e: { clientId: string }) => ({ clientId: e.clientId }))
  on('session.state', (_: unknown, e: { status: string }) => ({ status: e.status }))
  on('session.start', async (_: unknown, e: { cwd: string }) => {
    await during()

    return { cwd: e.cwd }
  })
  on('session.end', (_: unknown, e: { sessionId: string }) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: session.id }))
  on('session.authorize', () => ({ value: { handle: 'h', kind: 'bearer' } }))
  on('session.surfaces', () => ({ value: surfaces }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens: 1_000, window: 200_000, percent: 1 }, rateLimits: [] },
  }))
  on('classic.Stop', () => ({}))
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  on('turn.complete', (_: unknown, e: { answer: string }) => ({ text: e.answer }))
  on('tool.call', (_: unknown, e: { tool_use_id: string }) => replies.get(e.tool_use_id) ?? { result: {} })
  held = store

  const start = () => $.session.start({ cwd: '/', surface: surfaces[0] ?? null, isInteractive })

  await start()

  return { clock, replies, store, session, start }
}

let n = 0

const call = ($: any, replies: Map<string, Reply>, tool: string, args: object, reply: Reply, agentId?: string) => {
  const id = `toolu_${++n}`

  replies.set(id, reply)

  return $.tool.call({ tool, tool_use_id: id, ...args, ...(agentId === undefined ? {} : { agentId }) })
}

const edit = (path: string, lines: string[]) => ({
  args: { file_path: path, old_string: 'a', new_string: 'b' },
  reply: { result: { filePath: path, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines }] } },
})

const endTurn = ($: any, durationMs = 1_000, extra: object = {}) =>
  $.turn.complete({
    answer: 'Done.',
    durationMs,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
    ...extra,
  })

const submit = ($: any, text: string, kind = 'composer') => $.prompt.submit({ text, wait: false, origin: { kind } })

// The plugin saves behind its hooks: let what it has queued run.
const settle = async () => {
  for (let i = 0; i < 500; i++) await Promise.resolve()
}

// Set by each boot: the store of the test that runs.
let held: ReturnType<typeof memoryStore>

const ledger = async (): Promise<Ledger> => {
  await settle()

  const stored = parseLedger(held.read('facts'))

  if (stored === null) throw new Error('no record')

  return stored
}

const sums = async () => today(await ledger(), NOW).sums

test('a turn counts its tool calls and the lines they changed', async ($, on) => {
  const { replies } = await boot($, on)

  const first = edit('/p/a.ts', ['-old', '+new', '+more', '+most', ' same'])
  const second = edit('/p/a.ts', ['+x', '+y'])

  await call($, replies, 'Edit', first.args, first.reply)
  await call($, replies, 'Edit', second.args, second.reply)
  await call($, replies, 'Read', { file_path: '/p/b.ts' }, { result: { type: 'text' } })
  await endTurn($)

  expect(await sums()).toMatchObject({ added: 5, removed: 1, reads: 1, tools: 3 })
})

test('a created file counts its lines; file names are kept as base names', async ($, on) => {
  const { replies } = await boot($, on)

  await call(
    $,
    replies,
    'Write',
    { file_path: '/p/deep/new.ts', content: 'a\nb\nc\n' },
    { result: { type: 'create', filePath: '/p/deep/new.ts', content: 'a\nb\nc\n', structuredPatch: [], originalFile: null } },
  )
  await call(
    $,
    replies,
    'Write',
    { file_path: '/p/old.ts', content: 'x' },
    {
      result: {
        type: 'update',
        filePath: '/p/old.ts',
        content: 'x',
        structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-y', '+x'] }],
        originalFile: 'y',
      },
    },
  )
  await endTurn($)

  const day = today(await ledger(), NOW)

  expect(day.sums).toMatchObject({ created: 1, added: 4, removed: 1 })
  expect(day.names.files).toEqual({ 'new.ts': 1, 'old.ts': 1 })
  expect(JSON.stringify(day)).not.toContain('/p/')
})

test('a failed call counts as a call and changes no line', async ($, on) => {
  const { replies } = await boot($, on)
  const { args } = edit('/p/a.ts', [])

  await call($, replies, 'Edit', args, { result: 'no match', isError: true })
  await endTurn($)

  const day = today(await ledger(), NOW)

  expect(day.sums.tools).toBe(1)
  expect(day.sums.added ?? 0).toBe(0)
  expect(day.names.files ?? {}).toEqual({})
})

test('a prompt is counted by its words and never stored', async ($, on) => {
  await boot($, on)
  await submit($, 'Please fix this? Thanks!')
  await endTurn($)

  const l = await ledger()

  expect(today(l, NOW).sums).toMatchObject({ prompts: 1, please: 1, thanks: 1, promptWords: 4 })
  expect(l.best.questionsInPrompt?.value).toBe(1)
  expect(l.best.promptWords?.value).toBe(4)
  expect(l.best.promptsInSession?.value).toBe(1)
  expect(l.used).toEqual(['2026-03-10'])

  const json = JSON.stringify(held.read('facts'))

  expect(json).not.toContain('fix')
  expect(json).not.toContain('Please')
})

test('please and thanks are whole English words, at most once each per prompt', async ($, on) => {
  await boot($, on)
  await submit($, 'please please PLEASE, thank you, thx and thanks. Pleased? Thankful?')
  await submit($, 'pleasant, thanksgiving')
  await endTurn($)

  expect(await sums()).toMatchObject({ prompts: 2, please: 1, thanks: 1 })
})

test('notifications, schedules and peers are not prompts of the user', async ($, on) => {
  await boot($, on)

  for (const kind of ['task-notification', 'scheduled-trigger', 'peer']) await submit($, 'Please thanks', kind)

  await endTurn($)

  const l = await ledger()

  expect(today(l, NOW).sums.prompts ?? 0).toBe(0)
  expect(l.used).toEqual([])

  for (const kind of ['bridge', 'sdk', 'unclassified']) await submit($, 'hello', kind)

  await endTurn($)
  expect((await sums()).prompts).toBe(3)
})

test('time waiting on the user is taken out of the turn', async ($, on) => {
  const { clock } = await boot($, on)

  await submit($, 'go')
  await clock.advance(2 * MIN)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(6 * MIN)
  await $.session.state({ status: 'busy' })
  await clock.advance(2 * MIN)
  await endTurn($, 10 * MIN)

  const l = await ledger()

  expect(today(l, NOW + 10 * MIN).tops.turnMs).toBe(4 * MIN)
  // The busy minutes: 2 before the wait and 2 after, whole minutes.
  expect(l.best.busyDay?.value).toBe(4)
})

test('a session notes that it waits, and that it stopped', async ($, on) => {
  const { clock } = await boot($, on)

  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })

  const waiting = Object.values((await ledger()).live)

  expect(waiting).toEqual([{ seen: NOW, waiting: true }])

  await clock.advance(MIN)
  await $.session.state({ status: 'busy' })
  expect(Object.values((await ledger()).live)).toEqual([{ seen: NOW + MIN, waiting: false }])
})

test("a subagent's turn adds to the subagents' time and not to the turn's", async ($, on) => {
  const { clock } = await boot($, on)

  await clock.advance(6 * MIN)
  await endTurn($, 5 * MIN, { agentId: 'a1' })
  await endTurn($, 3 * MIN, { agentId: 'a2' })
  await endTurn($, 2 * MIN)

  const day = today(await ledger(), NOW)

  expect(day.sums.subagentMs).toBe(8 * MIN)
  expect(day.tops.subagentMs).toBe(5 * MIN)
  expect(day.tops.turnMs).toBe(2 * MIN)
  expect(day.sums.answers).toBe(1)
})

test('calls made by subagents count as tools and reads, not as the turn\'s', async ($, on) => {
  const { replies } = await boot($, on)

  await call($, replies, 'Read', { file_path: '/p/a' }, { result: {} }, 'a1')
  await call($, replies, 'Agent', { description: 'x' }, { result: { status: 'async_launched', agentId: 'a1' } })
  await endTurn($)

  const l = await ledger()

  expect(today(l, NOW).sums).toMatchObject({ tools: 2, reads: 1, subagentReads: 1, subagents: 1 })
  expect(l.best.toolsInTurn?.value).toBe(1)
})

test('an answer is counted by its words, and its sorry once', async ($, on) => {
  await boot($, on)
  await $.turn.complete({
    answer: 'Sorry about that. Sorry again, sorry!',
    durationMs: 1_000,
    isAborted: false,
    turnId: 't',
    reason: 'answer',
    usage: { input_tokens: 1, output_tokens: 250, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'm' },
  })
  await $.turn.complete({
    answer: 'sorry sorry from a subagent',
    durationMs: 1_000,
    isAborted: false,
    turnId: 't2',
    reason: 'answer',
    agentId: 'a1',
  })

  const l = await ledger()

  expect(today(l, NOW).sums).toMatchObject({ answers: 1, answerWords: 6, sorry: 1, tokens: 250 })
  expect(l.best.answerWords?.value).toBe(6)
  expect(JSON.stringify(held.read('facts'))).not.toContain('about')
})

test('a turn records its most files and its most actions', async ($, on) => {
  const { replies } = await boot($, on)

  for (const [path, lines] of [
    ['/p/a.ts', ['+1']],
    ['/q/a.ts', ['+1']],
    ['/p/b.ts', ['+1']],
    ['/p/b.ts', ['+1', '+2', '+3']],
  ] as const) {
    const { args, reply } = edit(path, [...lines])

    await call($, replies, 'Edit', args, reply)
  }

  await call($, replies, 'Read', { file_path: '/p/c' }, { result: {} })
  await endTurn($)

  const l = await ledger()

  expect(l.best.filesInTurn?.value).toBe(3)
  expect(l.best.toolsInTurn?.value).toBe(5)
  expect(l.best.editLines?.value).toBe(3)
  expect(l.best.toolsInMinute?.value).toBe(5)
  // The same file twice in a row at the end; a read between does not break it.
  expect(l.best.editsInRow?.value).toBe(2)
})

test('the same file edited again, with other calls between, is one run', async ($, on) => {
  const { replies } = await boot($, on)

  for (const path of ['/p/a.ts', '/p/a.ts', '/p/a.ts', '/p/b.ts']) {
    const { args, reply } = edit(path, ['+1'])

    await call($, replies, 'Edit', args, reply)
    await call($, replies, 'Read', { file_path: path }, { result: {} })
  }

  await endTurn($)
  expect((await ledger()).best.editsInRow?.value).toBe(3)
})

test('an answer that is the first option is counted', async ($, on) => {
  const { replies } = await boot($, on)
  const questions = [
    { question: 'Which?', header: 'h', multiSelect: false, options: [{ label: 'Yes' }, { label: 'No' }] },
    { question: 'And?', header: 'h', multiSelect: false, options: [{ label: 'Red' }, { label: 'Blue' }] },
    { question: 'Many?', header: 'h', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] },
  ]

  await call(
    $,
    replies,
    'AskUserQuestion',
    { questions },
    { result: { questions, answers: { 'Which?': 'Yes', 'And?': 'Blue', 'Many?': 'A, B' } } },
  )
  await endTurn($)

  expect((await sums()).firstOption).toBe(1)
})

test('the other session that prompted last makes a hop', async ($, on) => {
  await boot($, on, {
    entries: {
      facts: {
        v: 1,
        since: '2026-03-01',
        days: [],
        total: {},
        best: {},
        used: [],
        live: {},
        lastPrompt: { at: NOW - MIN, session: 'someone-else' },
        stretchFrom: NOW - MIN,
        github: {},
      },
    },
  })
  await submit($, 'one')
  await submit($, 'two')
  await endTurn($)
  await submit($, 'three')
  await endTurn($)

  expect((await sums()).hops).toBe(1)
})

test('sessions seen in the last five minutes are at once; old ones are dropped', async ($, on) => {
  await boot($, on, {
    entries: {
      facts: {
        v: 1,
        since: '2026-03-01',
        days: [],
        total: {},
        best: {},
        used: [],
        live: {
          recent: { seen: NOW - 4 * MIN, waiting: false },
          third: { seen: NOW - 20 * MIN, waiting: true },
          stale: { seen: NOW - 31 * MIN, waiting: true },
        },
        lastPrompt: null,
        stretchFrom: 0,
        github: {},
      },
    },
  })
  await endTurn($)

  const l = await ledger()

  expect(Object.keys(l.live).sort()).toEqual(['recent', 'session', 'third'])
  expect(today(l, NOW).tops.sessionsAtOnce).toBe(2)
})

test('a session counts once, when a person can be at it', async ($, on) => {
  await boot($, on)
  await endTurn($)

  expect((await sums()).sessions).toBe(1)
})

const finished = (id: string) =>
  `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n</task-notification>`

test('background work is timed from its start to its end', async ($, on) => {
  const { replies } = await boot($, on)

  await call($, replies, 'Bash', { command: 'sleep 9' }, {
    result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' },
  })
  await submit($, finished('b1'), 'task-notification')
  await endTurn($)

  const { backgroundMs } = today(await ledger(), NOW).tops

  expect(backgroundMs).toBeGreaterThanOrEqual(0)
  expect(backgroundMs).toBeLessThan(MIN)
})

test('the end of work that was never seen to start counts nothing', async ($, on) => {
  await boot($, on)
  await submit($, finished('zz'), 'task-notification')
  await endTurn($)

  expect(today(await ledger(), NOW).tops.backgroundMs).toBeUndefined()
})

test('a session no person can be at stores nothing', async ($, on) => {
  const { replies } = await boot($, on, { isInteractive: false, surfaces: [] })
  const { args, reply } = edit('/p/a.ts', ['+1'])

  await submit($, 'hello', 'sdk')
  await call($, replies, 'Edit', args, reply)
  await endTurn($)
  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })

  expect(held.read('facts')).toBeUndefined()
})

test('a surface that attaches later makes it a session a person is at', async ($, on) => {
  await boot($, on, { isInteractive: false, surfaces: [] })
  await endTurn($)
  expect(held.read('facts')).toBeUndefined()

  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
  await submit($, 'hello', 'sdk')
  await endTurn($)
  expect((await sums()).prompts).toBe(1)
})

test('a store that fails never reaches the session', async ($, on) => {
  const { replies } = await boot($, on)
  const { args, reply } = edit('/p/a.ts', ['+1'])

  held.state.refuse = true
  await submit($, 'hello')
  await call($, replies, 'Edit', args, reply)
  await endTurn($)
  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
})

// A store whose writes wait for the test: nothing the session does waits too.
test('a slow store holds up nothing, and the counts land when it answers', async ($, on) => {
  const { replies, store } = await boot($, on)
  let release = () => {}

  store.state.hold = new Promise<void>(resolve => {
    release = resolve
  })

  const { args, reply } = edit('/p/a.ts', ['+1', '+2'])

  // None of these may wait for the write: the test would hang here.
  await submit($, 'hello')
  await call($, replies, 'Edit', args, reply)
  await endTurn($)
  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
  await $.session.state({ status: 'busy' })
  await submit($, 'again')
  await endTurn($)
  expect(store.read('facts')).toBeUndefined()

  store.state.hold = null
  release()

  const day = today(await ledger(), NOW)

  // Both turns' counts, once each, in the order they happened.
  expect(day.sums).toMatchObject({ prompts: 2, added: 2, answers: 2, tools: 1 })
})

test("a subagent's waiting is not its working time", async ($, on) => {
  const { clock } = await boot($, on)

  await clock.advance(MIN)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(3 * MIN)
  await $.session.state({ status: 'busy' })
  await clock.advance(MIN)
  await endTurn($, 5 * MIN, { agentId: 'a1' })

  const day = today(await ledger(), NOW + 5 * MIN)

  expect(day.sums.subagentMs).toBe(2 * MIN)
  expect(day.tops.subagentMs).toBe(2 * MIN)
})

test('an interrupted turn counts its time and none of its answer', async ($, on) => {
  const { clock } = await boot($, on)

  await clock.advance(3 * MIN)
  await endTurn($, 2 * MIN, { isAborted: true, reason: 'aborted', answer: 'Sorry, I was cut o' })

  const day = today(await ledger(), NOW)

  expect(day.tops.turnMs).toBe(2 * MIN)
  expect(day.sums.answers ?? 0).toBe(0)
  expect(day.sums.answerWords ?? 0).toBe(0)
  expect(day.sums.sorry ?? 0).toBe(0)
})

// ---- a session ----

test('an app that attaches while the session starts is a person at it', async ($, on) => {
  const surfaces: string[] = []

  await boot($, on, {
    isInteractive: false,
    surfaces,
    during: async () => {
      surfaces.push('desktop')
      await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
    },
  })
  await submit($, 'hello', 'sdk')
  await endTurn($)

  expect((await sums()).prompts).toBe(1)
})

test('a reload is not another session', async ($, on) => {
  const { start } = await boot($, on)

  await endTurn($)
  await start()
  await endTurn($)
  await start()
  await endTurn($)

  expect((await sums()).sessions).toBe(1)
})

test('a session id that is refused once is not another session', async ($, on) => {
  const { session } = await boot($, on)

  session.id = 'mine'
  await endTurn($)
  Object.defineProperty(session, 'id', {
    get: () => {
      throw new Error('refused')
    },
    configurable: true,
  })
  await endTurn($)
  Object.defineProperty(session, 'id', { value: 'mine', writable: true })
  await endTurn($)

  const day = today(await ledger(), NOW)

  expect(day.sums.sessions).toBe(1)
  expect(day.tops.sessionsAtOnce).toBe(1)
})

test('/clear and /resume start another chat and another session', async ($, on) => {
  const { clock, session } = await boot($, on)
  const end = (reason: string) => $.session.end({ reason, sessionId: session.id, resume: { id: session.id } } as any)

  for (let i = 0; i < 3; i++) await submit($, 'one')

  await endTurn($)
  await end('clear')
  session.id = 'second'
  await clock.advance(MIN)

  for (let i = 0; i < 2; i++) await submit($, 'two')

  await endTurn($)
  await end('resume')
  session.id = 'third'
  await clock.advance(MIN)
  await submit($, 'three')
  await endTurn($)

  const l = await ledger()

  expect(l.best.promptsInSession?.value).toBe(3)
  expect(today(l, NOW).sums.sessions).toBe(3)
  expect(l.lastPrompt?.session).toBe('third')
  // One after the other: not at once, and no hop between them.
  expect(Object.keys(l.live)).toEqual(['third'])
  expect(today(l, NOW).tops.sessionsAtOnce).toBe(1)
  expect(today(l, NOW).sums.hops ?? 0).toBe(0)
})

test("the engine's own messages are not prompts of the user", async ($, on) => {
  await boot($, on)
  await $.prompt.submit({ text: 'idle', wait: false, origin: { kind: 'unclassified' }, isMeta: true } as any)
  await submit($, 'hello', 'unclassified')
  await endTurn($)

  expect((await sums()).prompts).toBe(1)
})

// ---- time the computer sleeps ----

const read = ($: any, replies: Map<string, Reply>) => call($, replies, 'Read', { file_path: '/p/a' }, { result: {} })

test('a turn the computer slept through counts the time awake', async ($, on) => {
  const { clock, replies } = await boot($, on)

  await submit($, 'go')
  await clock.advance(3 * MIN)
  await read($, replies)
  // The lid closes.
  await clock.advance(9 * 60 * MIN)
  await read($, replies)
  await clock.advance(2 * MIN)
  await endTurn($, 9 * 60 * MIN + 5 * MIN)

  const l = await ledger()

  expect(today(l, NOW + 9 * 60 * MIN).tops.turnMs).toBe(5 * MIN)
  expect(l.best.busyDay?.value).toBe(5)
})

test('a reload in a turn the computer slept through does not count the sleep', async ($, on) => {
  const { clock, start } = await boot($, on)

  await submit($, 'go')
  await clock.advance(9 * 60 * MIN)
  await start()
  await clock.advance(5 * MIN)
  await endTurn($, 9 * 60 * MIN + 5 * MIN)

  const l = await ledger()

  expect(today(l, NOW + 9 * 60 * MIN).tops.turnMs).toBe(5 * MIN)
  expect(l.best.busyDay?.value).toBe(5)
})

test('a long turn with something happening every few minutes is all work', async ($, on) => {
  const { clock, replies } = await boot($, on)

  await submit($, 'go')

  for (let i = 0; i < 6; i++) {
    await clock.advance(10 * MIN)
    await read($, replies)
  }

  await endTurn($, 60 * MIN)

  expect(today(await ledger(), NOW).tops.turnMs).toBe(60 * MIN)
})

test('a model that writes for a long time is at work', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })

  on('turn.step', async function* () {
    await clock.sleep(10 * MIN)
    yield { kind: 'text', index: 0, text: 'and on' }
    await clock.sleep(10 * MIN)

    return { turnId: 't1', index: 0, answer: 'and on', toolUses: [], stopReason: 'end_turn' }
  } as any)
  await boot($, on, { clock })

  const write = async () => {
    const stream = ($ as any).turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 3 })

    for await (const chunk of stream) void chunk

    await stream.result
  }
  const written = write()

  await clock.advance(10 * MIN)
  await clock.advance(10 * MIN)
  await written
  await endTurn($, 20 * MIN)

  expect(today(await ledger(), NOW).tops.turnMs).toBe(20 * MIN)
})

test('the time between two turns takes nothing from the second', async ($, on) => {
  const { clock } = await boot($, on)

  await endTurn($, MIN)
  await clock.advance(3 * 60 * MIN)
  await submit($, 'go')
  await clock.advance(12 * MIN)
  await endTurn($, 12 * MIN)

  expect(today(await ledger(), NOW).tops.turnMs).toBe(12 * MIN)
})

test('a wait of hours ago is still taken out of the turn it was in', async ($, on) => {
  const { clock, replies } = await boot($, on)

  await submit($, 'go')
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(60 * MIN)
  await $.session.state({ status: 'busy' })

  for (let i = 0; i < 15; i++) {
    await clock.advance(10 * MIN)
    await read($, replies)
  }

  await endTurn($, MIN, { agentId: 'a1' })
  await clock.advance(10 * MIN)
  await endTurn($, 220 * MIN)

  expect(today(await ledger(), NOW).tops.turnMs).toBe(160 * MIN)
})

test('where the band is drawn, a command that runs for 40 minutes is all work', async ($, on) => {
  const { clock, replies } = await boot($, on, { surfaces: ['desktop'] })

  await submit($, 'go')
  await clock.advance(40 * MIN)
  await read($, replies)
  await endTurn($, 40 * MIN)

  expect(today(await ledger(), NOW).tops.turnMs).toBe(40 * MIN)
})

// A clock that jumps while its timers stand still, as when the computer sleeps.
const sleepyClock = (on: any) => {
  let slept = 0
  const clock = mock.clock(
    ((event: string, ...rest: any[]) =>
      event === 'clock.now'
        ? on('clock.now', () => ({ value: clock.now() + slept }))
        : on(event, ...rest)) as any,
    { now: NOW },
  )

  return {
    advance: clock.advance,
    sleep: (ms: number) => {
      slept += ms
    },
  }
}

test('where the band is drawn, short sleeps in a long command are not work', async ($, on) => {
  const clock = sleepyClock(on)
  const { replies } = await boot($, on, { surfaces: ['desktop'], clock })

  await submit($, 'go')
  await clock.advance(MIN)

  // The computer wakes for a moment every ten minutes.
  for (let i = 0; i < 6; i++) {
    clock.sleep(10 * MIN)
    await clock.advance(20_000)
  }

  await clock.advance(20 * MIN)
  await read($, replies)
  await endTurn($, 83 * MIN)

  const worked = today(await ledger(), NOW).tops.turnMs ?? 0

  expect(worked).toBeGreaterThanOrEqual(20 * MIN)
  expect(worked).toBeLessThanOrEqual(23 * MIN)
})
