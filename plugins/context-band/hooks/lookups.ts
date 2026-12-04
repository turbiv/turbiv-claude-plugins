import type { EngineInterface } from 'claude-code'

import { clip } from './facts'
import type { Kind } from './facts'
import { changeLedger, dayOf, readLedger } from './tally'

// The facts that need `git` or `gh`. Each is looked up only when its turn in
// the band comes, never on a timer. Every command is read-only and runs as an
// argument vector, without a shell; nothing from a prompt or a reply is ever an
// argument. Every failure gives null: a missing command, a signed-out `gh`, a
// folder that is not a repository, a timeout.
//
// Git answers are kept in memory: after 5 minutes they are asked again, the
// slow ones once a day, and one that timed out is not asked again in the
// session. GitHub answers, failures included, are kept for 30 minutes in the
// saved record, so that all sessions share them.

export type Lookup = { id: string; kind: Kind; find: ($: EngineInterface, now: number) => Promise<string | null> }

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
const GIT_TIMEOUT_MS = 5_000
const GH_TIMEOUT_MS = 10_000
const GIT_AGAIN_MS = 5 * MINUTE_MS
const SLOW_AGAIN_MS = DAY_MS
const GH_AGAIN_MS = 30 * MINUTE_MS
const KEEP_MS = DAY_MS

const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
const GH_ENV = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }

type Answer = { at: number; text: string | null }

// Per session; a reload or a new session starts over.
const gitAnswers = new Map<string, Answer>()
const gaveUp = new Set<string>()
const githubAnswers = new Map<string, Answer>()

export function resetLookups(): void {
  gitAnswers.clear()
  gaveUp.clear()
  githubAnswers.clear()
}

// ---- running commands ----

// The text a command wrote, or null when it failed or its output was cut. A
// command that cannot run at all (not installed, killed after its time) rejects.
async function output(
  $: EngineInterface,
  argv: string[],
  env: Record<string, string>,
  timeoutMs: number,
): Promise<string | null> {
  const { exitCode, stdout, isStdoutTruncated } = await $.process.run(argv, { env, timeoutMs })

  return exitCode === 0 && !isStdoutTruncated ? stdout : null
}

type Run = { git: (args: string[]) => Promise<string | null>; gh: (args: string[]) => Promise<string | null> }

function runner($: EngineInterface): Run {
  return {
    git: args => output($, ['git', '--no-optional-locks', ...args], GIT_ENV, GIT_TIMEOUT_MS),
    gh: args => output($, ['gh', ...args], GH_ENV, GH_TIMEOUT_MS),
  }
}

// ---- small helpers ----

const num = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

const plural = (n: number, one: string, many: string): string => `${num(n)} ${n === 1 ? one : many}`

const rows = (text: string): string[] => text.split('\n').filter(l => l !== '')

const parts = (text: string): string[] => text.split('\0').filter(p => p !== '')

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const field = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((at, key) => (isRecord(at) ? at[key] : undefined), value)

const json = (text: string | null): unknown => {
  try {
    return text === null ? null : JSON.parse(text)
  } catch {
    return null
  }
}

// A count of at least `from`, or nothing.
const atLeast = (n: number, from: number, text: (n: number) => string): string | null =>
  Number.isFinite(n) && n >= from ? text(n) : null

// The sum of the counts of `git grep -c`, whose lines read `path:count`.
const grepTotal = (text: string): number =>
  rows(text).reduce((sum, row) => sum + (Number(row.slice(row.lastIndexOf(':') + 1)) || 0), 0)

const ago = (from: number, now: number): string => {
  const minutes = Math.max(0, Math.floor((now - from) / MINUTE_MS))
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)

  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${plural(minutes, 'minute', 'minutes')} ago`
  if (hours < 24) return `${plural(hours, 'hour', 'hours')} ago`
  if (days < 30) return `${plural(days, 'day', 'days')} ago`
  if (days < 365) return `${plural(Math.floor(days / 30), 'month', 'months')} ago`

  return `${plural(Math.floor(days / 365), 'year', 'years')} ago`
}

// ---- code languages ----

const LANGUAGES: Record<string, string> = {
  ts: 'TypeScript', tsx: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript',
  js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  py: 'Python', rb: 'Ruby', go: 'Go', rs: 'Rust', java: 'Java', kt: 'Kotlin', kts: 'Kotlin',
  swift: 'Swift', c: 'C', h: 'C', cc: 'C++', cpp: 'C++', cxx: 'C++', hpp: 'C++',
  cs: 'C#', php: 'PHP', scala: 'Scala', sh: 'Shell', bash: 'Shell', zsh: 'Shell',
  lua: 'Lua', dart: 'Dart', ex: 'Elixir', exs: 'Elixir', hs: 'Haskell', pl: 'Perl', zig: 'Zig',
}

const languageOf = (path: string): string | undefined => {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')

  return dot > 0 ? LANGUAGES[name.slice(dot + 1).toLowerCase()] : undefined
}

// `git ls-tree -r -l -z`: `mode type sha  size<TAB>path`, entries ended by NUL.
const mainLanguage = (tree: string): string | null => {
  const sizes = new Map<string, number>()

  for (const entry of parts(tree)) {
    const match = /^\d+ blob \S+\s+(\d+)\t(.+)$/s.exec(entry)
    const language = match?.[2] === undefined ? undefined : languageOf(match[2])

    if (match?.[1] !== undefined && language !== undefined) sizes.set(language, (sizes.get(language) ?? 0) + Number(match[1]))
  }

  const total = [...sizes.values()].reduce((a, b) => a + b, 0)
  const [top] = [...sizes.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))

  // "Mostly" needs half of the code, by the exact ratio: 49.6% is not 50%.
  if (top === undefined || total === 0 || top[1] * 2 < total) return null

  return `Mostly ${top[0]}: ${Math.round((top[1] / total) * 100)}% of the code`
}

// ---- the facts that come from git ----

// The date a year before `now`, local; null for 29 February.
const yearAgo = (now: number): string | null => {
  const d = new Date(now)
  const back = new Date(d.getFullYear() - 1, d.getMonth(), d.getDate(), 12)

  return back.getMonth() === d.getMonth() ? dayOf(back.getTime()) : null
}

type Source = (run: Run, now: number) => Promise<string | null>

const dirty: Source = async ({ git }) => {
  const out = await git(['status', '--porcelain'])

  return out === null ? null : atLeast(rows(out).length, 5, n => `${num(n)} files not committed`)
}

// Commits that no remote has. A repository without a remote has none to push to.
const unpushed: Source = async ({ git }) => {
  const remotes = await git(['remote'])

  if (remotes === null || remotes.trim() === '') return null

  const out = await git(['rev-list', '--count', 'HEAD', '--not', '--remotes'])

  return out === null ? null : atLeast(Number(out.trim()), 3, n => `${num(n)} commits not pushed`)
}

const yearAgoToday: Source = async ({ git }, now) => {
  const date = yearAgo(now)

  if (date === null) return null

  const out = await git(['log', '-1', '--format=%s', `--since=${date}T00:00:00`, `--until=${date}T23:59:59`])
  const title = out?.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()

  return title ? clip(`A year ago today: ${title}`) : null
}

const projectLines: Source = async ({ git }) => {
  const out = await git(['grep', '-I', '-c', '-e', ''])

  return out === null ? null : atLeast(grepTotal(out), 1, n => `${plural(n, 'line', 'lines')} in this project`)
}

const language: Source = async ({ git }) => {
  const out = await git(['ls-tree', '-r', '-l', '-z', 'HEAD'])

  return out === null ? null : mainLanguage(out)
}

const branches: Source = async ({ git }) => {
  const out = await git(['for-each-ref', '--format=%(refname)', 'refs/heads'])

  return out === null ? null : atLeast(rows(out).length, 5, n => `${num(n)} branches in this project`)
}

const biggestCommit: Source = async ({ git }) => {
  const out = await git(['log', '--shortstat', '--format='])

  if (out === null) return null

  const files = rows(out).map(row => Number(/^\s*(\d+) files? changed/.exec(row)?.[1] ?? 0))

  return atLeast(Math.max(0, ...files), 20, n => `Biggest commit: ${num(n)} files at once`)
}

const deepestFile: Source = async ({ git }) => {
  const out = await git(['ls-files', '-z'])

  if (out === null) return null

  const folders = parts(out).map(path => path.split('/').length - 1)

  return atLeast(Math.max(0, ...folders), 6, n => `Deepest file is ${num(n)} folders down`)
}

const todoNotes: Source = async ({ git }) => {
  const out = await git(['grep', '-I', '-c', '-w', '-e', 'TODO'])

  return out === null ? null : atLeast(grepTotal(out), 5, n => `${num(n)} TODO notes live in the code`)
}

const lastCommit: Source = async ({ git }, now) => {
  const out = await git(['log', '-1', '--format=%ct'])
  const seconds = out === null ? NaN : Number(out.trim())

  return Number.isFinite(seconds) && out?.trim() !== '' ? `Last commit: ${ago(seconds * 1000, now)}` : null
}

// ---- the facts that come from GitHub ----

const gql = (query: string, ...fields: string[]): string[] => [
  'api', 'graphql', '-f', `query=${query}`, ...fields,
]

const countAt = async (run: Run, args: string[], ...path: string[]): Promise<number> =>
  Number(field(json(await run.gh(args)), 'data', ...path))

// Reviews asked of the user in person: a team's are anybody's, a draft's can wait.
const needYou: Source = async run => {
  const search = 'is:pr is:open archived:false draft:false user-review-requested:@me'
  const query = `query { search(query: "${search}", type: ISSUE, first: 1) { issueCount } }`
  const n = await countAt(run, gql(query), 'search', 'issueCount')

  return n >= 1 ? `${plural(n, 'pull request', 'pull requests')} ${n === 1 ? 'needs' : 'need'} you` : null
}

const mergedHere: Source = async run => {
  const query =
    'query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){pullRequests(states:MERGED){totalCount}}}'
  const n = await countAt(run, gql(query, '-F', 'owner={owner}', '-F', 'repo={repo}'), 'repository', 'pullRequests', 'totalCount')

  return atLeast(n, 10, c => `${num(c)} pull requests merged here`)
}

const gaveReviews: Source = async (run, now) => {
  const query = 'query($from:DateTime!){viewer{contributionsCollection(from:$from){totalPullRequestReviewContributions}}}'
  const from = new Date(now - 7 * DAY_MS).toISOString()
  const n = await countAt(
    run,
    gql(query, '-f', `from=${from}`),
    'viewer', 'contributionsCollection', 'totalPullRequestReviewContributions',
  )

  return atLeast(n, 3, c => `You gave ${num(c)} code reviews this week`)
}

const contributions: Source = async run => {
  const query = 'query{viewer{contributionsCollection{contributionCalendar{totalContributions}}}}'
  const n = await countAt(run, gql(query), 'viewer', 'contributionsCollection', 'contributionCalendar', 'totalContributions')

  return atLeast(n, 100, c => `${num(c)} GitHub contributions in a year`)
}

// The open pull request of the current branch; no pull request is exit code 1.
const openPullRequest = async (run: Run): Promise<unknown> => {
  const pr = json(await run.gh(['pr', 'view', '--json', 'state,reviewDecision,statusCheckRollup,latestReviews']))

  return field(pr, 'state') === 'OPEN' ? pr : null
}

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ERROR'])

const checksFailed: Source = async run => {
  const checks = field(await openPullRequest(run), 'statusCheckRollup')

  if (!Array.isArray(checks)) return null

  const isFailed = (c: unknown): boolean =>
    [field(c, 'conclusion'), field(c, 'state')].some(v => typeof v === 'string' && FAILED.has(v))

  return checks.some(isFailed) ? 'Checks failed on your pull request' : null
}

// Shown only on the local day the approval was given.
const approved: Source = async (run, now) => {
  const pr = await openPullRequest(run)
  const reviews = field(pr, 'latestReviews')

  if (field(pr, 'reviewDecision') !== 'APPROVED' || !Array.isArray(reviews)) return null

  const isToday = (r: unknown): boolean => {
    const at = Date.parse(String(field(r, 'submittedAt')))

    return field(r, 'state') === 'APPROVED' && Number.isFinite(at) && dayOf(at) === dayOf(now)
  }

  return reviews.some(isToday) ? 'Your pull request was approved' : null
}

// ---- the table ----

// fast: asked again after 5 minutes. slow: once a day. gh: after 30 minutes,
// through the record. project: the answer is about this folder and branch.
type Tier = 'fast' | 'slow' | 'gh'
type Spec = { id: string; kind: Kind; tier: Tier; project?: true; source: Source }

const SPECS: readonly Spec[] = [
  { id: 'git-dirty', kind: 'mine', tier: 'fast', source: dirty },
  { id: 'git-unpushed', kind: 'mine', tier: 'fast', source: unpushed },
  { id: 'git-year-ago', kind: 'mine', tier: 'fast', source: yearAgoToday },
  { id: 'git-lines', kind: 'mine', tier: 'slow', source: projectLines },
  { id: 'git-language', kind: 'mine', tier: 'fast', source: language },
  { id: 'git-branches', kind: 'mine', tier: 'fast', source: branches },
  { id: 'git-biggest', kind: 'mine', tier: 'slow', source: biggestCommit },
  { id: 'git-deep', kind: 'mine', tier: 'fast', source: deepestFile },
  { id: 'git-todo', kind: 'mine', tier: 'slow', source: todoNotes },
  { id: 'git-last', kind: 'mine', tier: 'fast', source: lastCommit },
  { id: 'gh-needs-you', kind: 'needs', tier: 'gh', source: needYou },
  { id: 'gh-checks', kind: 'needs', tier: 'gh', project: true, source: checksFailed },
  { id: 'gh-approved', kind: 'needs', tier: 'gh', project: true, source: approved },
  { id: 'gh-merged', kind: 'mine', tier: 'gh', project: true, source: mergedHere },
  { id: 'gh-reviews', kind: 'mine', tier: 'gh', source: gaveReviews },
  { id: 'gh-contributions', kind: 'mine', tier: 'gh', source: contributions },
]

// ---- asking git ----

async function folder($: EngineInterface): Promise<string> {
  try {
    return await $.session.cwd()
  } catch {
    return ''
  }
}

async function findGit($: EngineInterface, spec: Spec, now: number): Promise<string | null> {
  const cwd = await folder($)
  const key = `${cwd}\0${spec.id}`

  if (gaveUp.has(key)) return null

  const held = gitAnswers.get(key)

  if (held !== undefined && now >= held.at && now - held.at < (spec.tier === 'slow' ? SLOW_AGAIN_MS : GIT_AGAIN_MS)) {
    return held.text
  }

  try {
    const text = clipped(await spec.source(runner($), now))

    gitAnswers.set(key, { at: now, text })

    return text
  } catch {
    // No git, or it took too long: not again in this session.
    gaveUp.add(key)

    return null
  }
}

const clipped = (text: string | null): string | null => (text === null ? null : clip(text))

// ---- asking GitHub ----

// FNV-1a: a short key for the folder and the branch, so that no name is saved.
const shortHash = (text: string): string => {
  let h = 0x811c9dc5

  for (const c of text) {
    h = Math.imul(h ^ (c.codePointAt(0) ?? 0), 0x01000193) >>> 0
  }

  return h.toString(16).padStart(8, '0')
}

const isFresh = (answer: Answer | undefined, now: number): answer is Answer =>
  answer !== undefined && now >= answer.at && now - answer.at < GH_AGAIN_MS

async function githubKey($: EngineInterface, spec: Spec): Promise<string | null> {
  if (spec.project !== true) return spec.id

  const cwd = await folder($)
  const branch = await runner($).git(['rev-parse', '--abbrev-ref', 'HEAD'])

  return branch === null ? null : `${spec.id}:${shortHash(`${cwd}\0${branch.trim()}`)}`
}

async function remember($: EngineInterface, key: string, answer: Answer): Promise<void> {
  githubAnswers.set(key, answer)

  // Without a record yet, the first fill must still be able to make one.
  if ((await readLedger($)) === null) return

  await changeLedger($, ledger => ({
    ...ledger,
    github: {
      ...Object.fromEntries(Object.entries(ledger.github).filter(([, a]) => answer.at - a.at <= KEEP_MS)),
      [key]: answer,
    },
  }))
}

async function findGithub($: EngineInterface, spec: Spec, now: number): Promise<string | null> {
  const key = await githubKey($, spec)

  if (key === null) return null

  const here = githubAnswers.get(key)

  if (isFresh(here, now)) return here.text

  const shared = (await readLedger($))?.github[key]

  if (isFresh(shared, now)) {
    githubAnswers.set(key, shared)

    return shared.text
  }

  let text: string | null = null

  try {
    text = clipped(await spec.source(runner($), now))
  } catch {
    // Not installed, or no answer in time: asked again after 30 minutes.
  }

  await remember($, key, { at: now, text })

  return text
}

async function runSpec($: EngineInterface, spec: Spec, now: number): Promise<string | null> {
  try {
    return spec.tier === 'gh' ? await findGithub($, spec, now) : await findGit($, spec, now)
  } catch {
    return null
  }
}

function lookupOf(spec: Spec): Lookup {
  return { id: spec.id, kind: spec.kind, find: ($, now) => runSpec($, spec, now) }
}

export const LOOKUPS: readonly Lookup[] = SPECS.map(lookupOf)

// One lookup by its id, for a caller that may not pass `$` to a function it
// holds in a variable (the engine allows `$` only to a function it can see).
export async function findFact($: EngineInterface, id: string, now: number): Promise<string | null> {
  const spec = SPECS.find(s => s.id === id)

  return spec === undefined ? null : runSpec($, spec, now)
}
