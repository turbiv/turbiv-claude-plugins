import { expect, test } from 'claude-code/testing'

import { LOOKUPS, resetLookups } from '../hooks/lookups'
import { freshLedger, parseLedger } from '../hooks/tally'

// 4 December 2026, 15:00, local time.
const NOW = new Date(2026, 11, 4, 15).getTime()
const MIN = 60_000
const CWD = '/work/project'

type Reply = { exitCode?: number; stdout?: string; isStdoutTruncated?: boolean } | 'reject'
type Call = { argv: readonly string[]; env: Record<string, string> | undefined; timeoutMs: number | undefined }

const lookup = (id: string) => {
  const found = LOOKUPS.find(l => l.id === id)

  if (found === undefined) throw new Error(`no lookup ${id}`)

  return found
}

// The plugin's `$`, as far as the lookups use it: an in-memory store, the
// session's folder, and `process.run` answered by the test.
type Held = Map<string, { value: unknown; version: number }>

const memoryStore = (entries: Record<string, unknown>) => {
  const held: Held = new Map(Object.entries(entries).map(([k, value]) => [k, { value, version: 1 }]))

  return {
    held,
    get: async (key: string, opts?: { isVersioned?: true }) => {
      const entry = held.get(key)

      return opts?.isVersioned ? { value: entry?.value, version: entry?.version ?? 0 } : entry?.value
    },
    set: async (key: string, value: unknown, opts?: { ifVersion?: number }) => {
      const version = held.get(key)?.version ?? 0

      if (opts?.ifVersion !== undefined && opts.ifVersion !== version) return { isSet: false, version }

      held.set(key, { value, version: version + 1 })

      return { isSet: true, version: version + 1 }
    },
  }
}

// The engine of the test that runs; `boot` makes a new one.
let $: any

// `answer` gets each command and gives its reply; a command it does not know
// is "not a repository" (128).
const boot = (
  answer: (argv: readonly string[]) => Reply | undefined,
  entries: Record<string, unknown> = {},
  cwd = CWD,
) => {
  const calls: Call[] = []
  const store = memoryStore(entries)

  resetLookups()
  $ = {
    store,
    session: { cwd: async () => cwd },
    process: {
      run: async (argv: readonly string[], init?: { env?: Record<string, string>; timeoutMs?: number }) => {
        calls.push({ argv, env: init?.env, timeoutMs: init?.timeoutMs })

        const reply = answer(argv) ?? { exitCode: 128 }

        if (reply === 'reject') throw new Error('timed out')

        return { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false, ...reply }
      },
    },
  }

  return { calls, store: { read: (key: string) => store.held.get(key)?.value } }
}

const is = (argv: readonly string[], ...words: string[]): boolean => words.every(w => argv.includes(w))
const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n')
const withLedger = () => ({ facts: freshLedger(NOW) })

// A gh answer for one kind of query.
const graphql = (word: string, data: unknown) => (argv: readonly string[]): Reply | undefined =>
  is(argv, 'gh', 'api', 'graphql') && argv.some(a => a.includes(word)) ? { stdout: JSON.stringify({ data }) } : undefined

test('5 changed files give a fact; 4 give none', async () => {
  const { calls } = boot(argv => (is(argv, 'git', 'status') ? { stdout: lines(5) } : undefined))

  expect(await lookup('git-dirty').find($, NOW)).toBe('5 files not committed')

  resetLookups()
  calls.length = 0
  boot(argv => (is(argv, 'git', 'status') ? { stdout: lines(4) } : undefined))

  expect(await lookup('git-dirty').find($, NOW)).toBeNull()
})

test('exit code 128, not a repository, gives nothing for every git lookup', async () => {
  boot(() => ({ exitCode: 128 }))

  for (const l of LOOKUPS.filter(l => l.id.startsWith('git-'))) expect(await l.find($, NOW)).toBeNull()
})

test('git runs read-only: no optional locks, no prompts, a 5 second limit', async () => {
  const { calls } = boot(argv => (is(argv, 'git', 'status') ? { stdout: lines(6) } : undefined))

  await lookup('git-dirty').find($, NOW)

  expect(calls[0]?.argv.slice(0, 2)).toEqual(['git', '--no-optional-locks'])
  expect(calls[0]?.env).toMatchObject({ GIT_TERMINAL_PROMPT: '0' })
  expect(calls[0]?.timeoutMs).toBe(5_000)
})

test('git is asked again after 5 minutes, not before', async () => {
  const { calls } = boot(argv => (is(argv, 'git', 'status') ? { stdout: lines(6) } : undefined))

  await lookup('git-dirty').find($, NOW)
  await lookup('git-dirty').find($, NOW + 4 * MIN)

  expect(calls).toHaveLength(1)

  await lookup('git-dirty').find($, NOW + 6 * MIN)

  expect(calls).toHaveLength(2)
})

test('a git lookup that timed out is not run again in the session', async () => {
  const { calls } = boot(() => 'reject')

  expect(await lookup('git-lines').find($, NOW)).toBeNull()
  expect(await lookup('git-lines').find($, NOW + 2 * 86_400_000)).toBeNull()
  expect(calls).toHaveLength(1)

  resetLookups()
  await lookup('git-lines').find($, NOW)

  expect(calls).toHaveLength(2)
})

test('slow git is asked once a day', async () => {
  const { calls } = boot(argv => (is(argv, 'git', 'grep') ? { stdout: 'a.ts:1200\nb.ts:34' } : undefined))

  expect(await lookup('git-lines').find($, NOW)).toBe('1,234 lines in this project')

  await lookup('git-lines').find($, NOW + 3 * 3_600_000)

  expect(calls).toHaveLength(1)

  await lookup('git-lines').find($, NOW + 25 * 3_600_000)

  expect(calls).toHaveLength(2)
})

test('commits not pushed: from 3, and none in a repository without a remote', async () => {
  boot(argv => {
    if (is(argv, 'remote')) return { stdout: 'origin\n' }
    if (is(argv, 'rev-list')) return { stdout: '3\n' }
  })

  expect(await lookup('git-unpushed').find($, NOW)).toBe('3 commits not pushed')

  const noRemote = boot(argv => {
    if (is(argv, 'remote')) return { stdout: '' }
    if (is(argv, 'rev-list')) return { stdout: '57\n' }
  })

  expect(await lookup('git-unpushed').find($, NOW)).toBeNull()
  expect(noRemote.calls.some(c => c.argv.includes('rev-list'))).toBe(false)

  boot(argv => {
    if (is(argv, 'remote')) return { stdout: 'origin\n' }
    if (is(argv, 'rev-list')) return { stdout: '2\n' }
  })

  expect(await lookup('git-unpushed').find($, NOW)).toBeNull()
})

test('a year ago today: the title, cut to 45 characters, from that date', async () => {
  const { calls } = boot(argv => (is(argv, 'log') ? { stdout: 'Fix the login page\n' } : undefined))

  expect(await lookup('git-year-ago').find($, NOW)).toBe('A year ago today: Fix the login page')
  expect(calls[0]?.argv.join(' ')).toContain('2025-12-04')

  boot(argv => (is(argv, 'log') ? { stdout: `${'Rework everything about the login page '.repeat(3)}\n` } : undefined))

  const text = await lookup('git-year-ago').find($, NOW)

  expect([...(text ?? '')].length).toBe(45)
  expect(text?.endsWith('…')).toBe(true)

  boot(argv => (is(argv, 'log') ? { stdout: '\n' } : undefined))

  expect(await lookup('git-year-ago').find($, NOW)).toBeNull()
})

test('the main language is shown by the size of its files', async () => {
  const entry = (size: number, path: string) => `100644 blob abc123 ${String(size).padStart(7)}\t${path}`

  boot(argv =>
    is(argv, 'ls-tree')
      ? { stdout: [entry(640, 'a/x.ts'), entry(360, 'b.py'), entry(9_000, 'logo.png'), entry(50, 'README.md')].join('\0') + '\0' }
      : undefined,
  )

  expect(await lookup('git-language').find($, NOW)).toBe('Mostly TypeScript: 64% of the code')

  boot(argv => (is(argv, 'ls-tree') ? { stdout: entry(9_000, 'logo.png') + '\0' } : undefined))

  expect(await lookup('git-language').find($, NOW)).toBeNull()

  // Under half is not "mostly": 495 of 1,000 is 49.5%, which must not show as 50%.
  boot(argv => (is(argv, 'ls-tree') ? { stdout: [entry(495, 'a.ts'), entry(300, 'b.py'), entry(205, 'c.go')].join('\0') + '\0' } : undefined))

  expect(await lookup('git-language').find($, NOW)).toBeNull()

  boot(argv => (is(argv, 'ls-tree') ? { stdout: [entry(500, 'a.ts'), entry(300, 'b.py'), entry(200, 'c.go')].join('\0') + '\0' } : undefined))

  expect(await lookup('git-language').find($, NOW)).toBe('Mostly TypeScript: 50% of the code')

  boot(argv => (is(argv, 'ls-tree') ? { stdout: [entry(23, 'a.ts'), entry(20, 'b.py'), entry(20, 'c.go'), entry(19, 'd.rb'), entry(18, 'e.rs')].join('\0') + '\0' } : undefined))

  expect(await lookup('git-language').find($, NOW)).toBeNull()
})

test('branches, biggest commit, depth, TODO notes and the last commit', async () => {
  boot(argv => {
    if (is(argv, 'for-each-ref')) return { stdout: lines(15) }
    if (is(argv, '--shortstat')) return { stdout: ' 3 files changed, 4 insertions(+)\n\n 96 files changed, 9 deletions(-)\n\n 1 file changed, 1 insertion(+)\n' }
    if (is(argv, 'ls-files')) return { stdout: ['a.ts', 'a/b/c/d/e/f/g/h/i/j.ts', 'a/b.ts'].join('\0') + '\0' }
    if (is(argv, 'grep')) return { stdout: 'a.ts:20\nb.ts:3' }
    if (is(argv, '--format=%ct')) return { stdout: `${Math.floor((NOW - 2 * 3_600_000) / 1000)}\n` }
  })

  expect(await lookup('git-branches').find($, NOW)).toBe('15 branches in this project')
  expect(await lookup('git-biggest').find($, NOW)).toBe('Biggest commit: 96 files at once')
  expect(await lookup('git-deep').find($, NOW)).toBe('Deepest file is 9 folders down')
  expect(await lookup('git-todo').find($, NOW)).toBe('23 TODO notes live in the code')
  expect(await lookup('git-last').find($, NOW)).toBe('Last commit: 2 hours ago')
})

test('the last commit reads in the singular', async () => {
  boot(argv => (is(argv, '--format=%ct') ? { stdout: `${Math.floor((NOW - 61 * MIN) / 1000)}\n` } : undefined))

  expect(await lookup('git-last').find($, NOW)).toBe('Last commit: 1 hour ago')
})

test('counts under their minimum give nothing', async () => {
  boot(argv => {
    if (is(argv, 'for-each-ref')) return { stdout: lines(4) }
    if (is(argv, '--shortstat')) return { stdout: ' 19 files changed, 4 insertions(+)\n' }
    if (is(argv, 'ls-files')) return { stdout: 'a/b/c/d/e/f.ts\0' }
    if (is(argv, 'grep')) return { stdout: 'a.ts:4' }
  })

  expect(await lookup('git-branches').find($, NOW)).toBeNull()
  expect(await lookup('git-biggest').find($, NOW)).toBeNull()
  expect(await lookup('git-deep').find($, NOW)).toBeNull()
  expect(await lookup('git-todo').find($, NOW)).toBeNull()
})

test('a cut-off list of commits gives no biggest commit', async () => {
  boot(argv => (is(argv, '--shortstat') ? { stdout: ' 96 files changed\n', isStdoutTruncated: true } : undefined))

  expect(await lookup('git-biggest').find($, NOW)).toBeNull()
})

test('pull requests that need you, in the singular too; none gives nothing', async () => {
  const { calls } = boot(graphql('review-requested', { search: { issueCount: 2 } }))

  expect(await lookup('gh-needs-you').find($, NOW)).toBe('2 pull requests need you')
  // Asked of the user in person, not of a team, and ready for a review.
  expect(calls[0]?.argv.join(' ')).toContain('draft:false user-review-requested:@me')
  expect(calls[0]?.env).toMatchObject({ GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' })
  expect(calls[0]?.timeoutMs).toBe(10_000)
  expect(lookup('gh-needs-you').kind).toBe('needs')

  boot(graphql('review-requested', { search: { issueCount: 1 } }))

  expect(await lookup('gh-needs-you').find($, NOW)).toBe('1 pull request needs you')

  boot(graphql('review-requested', { search: { issueCount: 0 } }))

  expect(await lookup('gh-needs-you').find($, NOW)).toBeNull()
})

test('merged pull requests: the total, from 10', async () => {
  const { calls } = boot(argv => {
    if (is(argv, 'rev-parse')) return { stdout: 'main\n' }

    return graphql('MERGED', { repository: { pullRequests: { totalCount: 1_148 } } })(argv)
  })

  expect(await lookup('gh-merged').find($, NOW)).toBe('1,148 pull requests merged here')
  expect(calls.find(c => c.argv.includes('graphql'))?.argv.join(' ')).toContain('{owner}')

  boot(argv => {
    if (is(argv, 'rev-parse')) return { stdout: 'main\n' }

    return graphql('MERGED', { repository: { pullRequests: { totalCount: 9 } } })(argv)
  })

  expect(await lookup('gh-merged').find($, NOW)).toBeNull()
})

test('reviews this week and contributions in a year, from 3 and from 100', async () => {
  const { calls } = boot(argv => {
    if (argv.some(a => a.includes('totalPullRequestReviewContributions')))
      return { stdout: JSON.stringify({ data: { viewer: { contributionsCollection: { totalPullRequestReviewContributions: 5 } } } }) }
    if (argv.some(a => a.includes('totalContributions')))
      return { stdout: JSON.stringify({ data: { viewer: { contributionsCollection: { contributionCalendar: { totalContributions: 940 } } } } }) }
  })

  expect(await lookup('gh-reviews').find($, NOW)).toBe('You gave 5 code reviews this week')
  expect(await lookup('gh-contributions').find($, NOW)).toBe('940 GitHub contributions in a year')
  expect(calls[0]?.argv.join(' ')).toContain(new Date(NOW - 7 * 86_400_000).toISOString())
})

test('reviews under 3 and contributions under 100 give nothing', async () => {
  boot(argv => {
    if (argv.some(a => a.includes('totalPullRequestReviewContributions')))
      return { stdout: JSON.stringify({ data: { viewer: { contributionsCollection: { totalPullRequestReviewContributions: 2 } } } }) }
    if (argv.some(a => a.includes('totalContributions')))
      return { stdout: JSON.stringify({ data: { viewer: { contributionsCollection: { contributionCalendar: { totalContributions: 99 } } } } }) }
  })

  expect(await lookup('gh-reviews').find($, NOW)).toBeNull()
  expect(await lookup('gh-contributions').find($, NOW)).toBeNull()
})

const pr = (part: object) => (argv: readonly string[]): Reply | undefined => {
  if (is(argv, 'rev-parse')) return { stdout: 'feature\n' }
  if (is(argv, 'gh', 'pr', 'view')) return { stdout: JSON.stringify({ state: 'OPEN', reviewDecision: '', statusCheckRollup: [], latestReviews: [], ...part }) }
}

test('failed checks on the open pull request of this branch', async () => {
  boot(pr({ statusCheckRollup: [{ conclusion: 'SUCCESS' }, { conclusion: 'FAILURE' }] }))

  expect(await lookup('gh-checks').find($, NOW)).toBe('Checks failed on your pull request')
  expect(lookup('gh-checks').kind).toBe('needs')

  boot(pr({ statusCheckRollup: [{ conclusion: 'SUCCESS' }, { conclusion: '', status: 'IN_PROGRESS' }, { state: 'SUCCESS' }] }))

  expect(await lookup('gh-checks').find($, NOW)).toBeNull()

  boot(pr({ statusCheckRollup: [{ state: 'ERROR' }] }))

  expect(await lookup('gh-checks').find($, NOW)).toBe('Checks failed on your pull request')

  boot(pr({ state: 'MERGED', statusCheckRollup: [{ conclusion: 'FAILURE' }] }))

  expect(await lookup('gh-checks').find($, NOW)).toBeNull()
})

test('no pull request for the branch (exit code 1) gives nothing', async () => {
  boot(argv => (is(argv, 'rev-parse') ? { stdout: 'feature\n' } : is(argv, 'pr', 'view') ? { exitCode: 1 } : undefined))

  expect(await lookup('gh-checks').find($, NOW)).toBeNull()
  expect(await lookup('gh-approved').find($, NOW)).toBeNull()
})

test('an approval shows on the local day it was given only', async () => {
  const approved = (at: number) =>
    pr({ reviewDecision: 'APPROVED', latestReviews: [{ state: 'APPROVED', submittedAt: new Date(at).toISOString() }] })

  boot(approved(NOW - 2 * 3_600_000))

  expect(await lookup('gh-approved').find($, NOW)).toBe('Your pull request was approved')
  expect(lookup('gh-approved').kind).toBe('needs')

  boot(approved(NOW - 20 * 3_600_000))

  expect(await lookup('gh-approved').find($, NOW)).toBeNull()

  boot(pr({ reviewDecision: 'REVIEW_REQUIRED', latestReviews: [{ state: 'APPROVED', submittedAt: new Date(NOW).toISOString() }] }))

  expect(await lookup('gh-approved').find($, NOW)).toBeNull()
})

test('gh signed out, not installed or timed out gives nothing, and is not tried again for 30 minutes', async () => {
  for (const reply of [{ exitCode: 4 }, 'reject'] as Reply[]) {
    const { calls } = boot(() => reply)

    expect(await lookup('gh-needs-you').find($, NOW)).toBeNull()
    expect(await lookup('gh-needs-you').find($, NOW + 29 * MIN)).toBeNull()
    expect(calls).toHaveLength(1)

    await lookup('gh-needs-you').find($, NOW + 31 * MIN)

    expect(calls).toHaveLength(2)
  }
})

test('gh with output that is not JSON gives nothing', async () => {
  boot(() => ({ stdout: 'not json' }))

  expect(await lookup('gh-needs-you').find($, NOW)).toBeNull()
  expect(await lookup('gh-contributions').find($, NOW)).toBeNull()
})

test('another session within 30 minutes reads the answer from the record and runs nothing', async () => {
  const first = boot(graphql('review-requested', { search: { issueCount: 2 } }), withLedger())

  expect(await lookup('gh-needs-you').find($, NOW)).toBe('2 pull requests need you')
  expect(first.calls).toHaveLength(1)

  const saved = first.store.read('facts')

  expect(parseLedger(saved)?.github['gh-needs-you']).toEqual({ at: NOW, text: '2 pull requests need you' })

  const second = boot(() => 'reject', { facts: saved })

  expect(await lookup('gh-needs-you').find($, NOW + 20 * MIN)).toBe('2 pull requests need you')
  expect(second.calls).toHaveLength(0)
})

test('a failure is kept in the record too', async () => {
  const { store } = boot(() => ({ exitCode: 4 }), withLedger())

  await lookup('gh-needs-you').find($, NOW)

  expect(parseLedger(store.read('facts'))?.github['gh-needs-you']).toEqual({ at: NOW, text: null })
})

test('the answer about a project is kept under the id and a hash, with no name in the record', async () => {
  const { store } = boot(
    argv => (is(argv, 'rev-parse') ? { stdout: 'feature-branch\n' } : graphql('MERGED', { repository: { pullRequests: { totalCount: 40 } } })(argv)),
    withLedger(),
  )

  await lookup('gh-merged').find($, NOW)

  const keys = Object.keys(parseLedger(store.read('facts'))?.github ?? {})

  expect(keys).toHaveLength(1)
  expect(keys[0]).toMatch(/^gh-merged:[0-9a-f]{8}$/)
  expect(JSON.stringify(store.read('facts'))).not.toContain('feature-branch')
  expect(JSON.stringify(store.read('facts'))).not.toContain('project')
})

test('another branch of the same folder is another answer', async () => {
  const answer = (branch: string) => (argv: readonly string[]) =>
    is(argv, 'rev-parse') ? { stdout: `${branch}\n` } : graphql('MERGED', { repository: { pullRequests: { totalCount: 40 } } })(argv)

  const { calls, store } = boot(answer('one'), withLedger())

  await lookup('gh-merged').find($, NOW)
  await lookup('gh-merged').find($, NOW + MIN)

  expect(calls.filter(c => c.argv.includes('graphql'))).toHaveLength(1)

  const two = boot(answer('two'), { facts: store.read('facts') })

  await lookup('gh-merged').find($, NOW + 2 * MIN)

  expect(two.calls.filter(c => c.argv.includes('graphql'))).toHaveLength(1)
  expect(Object.keys(parseLedger(two.store.read('facts'))?.github ?? {})).toHaveLength(2)
})

test('entries older than a day are dropped when one is written', async () => {
  const old = { ...freshLedger(NOW), github: { stale: { at: NOW - 25 * 3_600_000, text: 'x' }, recent: { at: NOW - 3_600_000, text: 'y' } } }
  const { store } = boot(graphql('review-requested', { search: { issueCount: 2 } }), { facts: old })

  await lookup('gh-needs-you').find($, NOW)

  expect(Object.keys(parseLedger(store.read('facts'))?.github ?? {}).sort()).toEqual(['gh-needs-you', 'recent'])
})

test('no argument of any command comes from the session: only constants and the clock', async () => {
  const run = async (cwd: string) => {
    const { calls } = boot(argv => (is(argv, 'rev-parse') ? { stdout: 'main\n' } : { stdout: '[]' }), withLedger(), cwd)

    for (const l of LOOKUPS) await l.find($, NOW)

    return calls.map(c => c.argv)
  }

  const one = await run('/work/first')
  const two = await run('/elsewhere/second')

  expect(one.length).toBeGreaterThan(LOOKUPS.length)
  expect(two).toEqual(one)
  expect(one.every(argv => argv[0] === 'git' || argv[0] === 'gh')).toBe(true)
  // A lookup takes the engine and the time, never text.
  expect(LOOKUPS.every(l => l.find.length === 2)).toBe(true)
})

test('every fact fits 45 characters, and the kinds are as designed', async () => {
  expect(LOOKUPS).toHaveLength(16)
  expect(new Set(LOOKUPS.map(l => l.id)).size).toBe(16)

  for (const id of ['gh-needs-you', 'gh-checks', 'gh-approved']) expect(lookup(id).kind).toBe('needs')
  for (const l of LOOKUPS.filter(l => !['gh-needs-you', 'gh-checks', 'gh-approved'].includes(l.id))) expect(l.kind).toBe('mine')

  boot(argv => (is(argv, 'log') ? { stdout: `${'x'.repeat(200)}\n` } : undefined))

  expect([...((await lookup('git-year-ago').find($, NOW)) ?? '')].length).toBeLessThanOrEqual(45)
})
