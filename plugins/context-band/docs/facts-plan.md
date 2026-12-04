# Band facts: build plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When Spotify is not playing, the right side of the band rotates through short, true, interesting facts.

**Architecture:** Hooks that already exist feed a counter in memory, which is merged into one record in the plugin's store at the end of each turn. Pure functions turn that record, the clock and a fixed list into facts. A small rotation picks the next fact every 20 seconds and writes it to an atom that the band draws.

**Tech stack:** TypeScript, the Claude Code plugin API (`$.store`, `$.process`, `$.fs`, `$.clock`), `claude-code/testing`.

**Spec:** [facts-design.md](facts-design.md). Read it in full first; its tables are the list of facts, with each one's source and the condition under which it shows.

## Global constraints

- All paths below are relative to `plugins/context-band/`.
- New logic goes in new files. Edits to `hooks/register.tsx`, `hooks/activity.ts` and `hooks/pace.ts` stay small: two other features are being built in them. A module hooks an event once, so new counting is called from the hooks that are already there, as `wake` is.
- Do not touch `hooks/crab.ts`, or change when a crab mood shows.
- A fact is at most 45 characters as drawn, in plain English, with correct singular forms. File names that would make it longer are cut with `…`.
- The text of prompts and replies is never stored or logged.
- In a terminal session: count, but draw nothing, start no rotation and look nothing up.
- No error may reach the session: a failed save, lookup or first fill is caught, and the fact does not show.
- Match the code style of `hooks/pace.ts`: pure exported functions first, module state below them, comments that say why.
- Tests: `"$CLAUDE_CODE_EXECPATH" plugin test plugins/context-band` from the repo root. Types: `npx -y -p typescript@5.9.3 tsc -p /private/tmp/claude-501/s/377388429459/scratchpad/tsc`; one error in `tests/billing.test.tsx` was there before.
- Commit on the current branch after each task. Never push or merge.

## Review focus

1. Two sessions end a turn at the same moment: both sets of counts are kept. (Task 1)
2. The store holds something malformed, or written by another version: it reads as an empty record, and nothing throws. (Task 1)
3. A turn runs past midnight: its minutes land on the right days, and today starts from zero. (Task 1)
4. Notifications, scheduled prompts and messages from other sessions arrive as prompts: they are not counted as the user's. (Task 2)
5. Not a git folder, no `gh`, signed out, or a lookup that hangs: the next fact shows instead, and the band never waits. (Tasks 4 and 5)

### Task 1: The record and how it is saved

**Files:** Create `hooks/tally.ts`, `tests/tally.test.tsx`.

**Interfaces, produced:**

```ts
export type Day = {
  date: string                                    // local, YYYY-MM-DD
  minutes: string                                 // 1,440 bits as 360 hex characters, or ''
  sums: Record<string, number>
  tops: Record<string, number>                    // the day's largest single value
  names: Record<string, Record<string, number>>   // 'tools', 'models', 'files'
}
export type Best = { value: number; at: number; announced: string }   // announced: the day, or ''
export type Ledger = {
  v: 1
  since: string                                   // the day counting began
  days: Day[]                                     // oldest first, at most 60
  total: Record<string, number>
  best: Record<string, Best>
  used: string[]                                  // days with a prompt, oldest first, at most 400
  live: Record<string, { seen: number; waiting: boolean }>   // by session id
  lastPrompt: { at: number; session: string } | null
  stretchFrom: number                             // first prompt since the last 30-minute gap
  github: Record<string, { at: number; text: string | null }>
}
export type Delta = {
  sums: Record<string, number>; tops: Record<string, number>; best: Record<string, number>
  names: Record<string, Record<string, number>>
  busy: { from: number; to: number }[]            // working time, without waiting on the user
  prompts: { at: number }[]
}
export const EMPTY: () => Delta
export const dayOf: (at: number) => string
export const parseLedger: (stored: unknown) => Ledger | null       // null: no usable record
export const freshLedger: (now: number, used?: string[]) => Ledger
export const mergeDelta: (ledger: Ledger, delta: Delta, session: string, now: number) => Ledger
export const today: (ledger: Ledger, now: number) => Day
export const busyMinutes: (day: Day) => number
export const streaks: (used: string[], now: number) => { current: number; best: number }
export function readLedger($: EngineInterface): Promise<Ledger | null>
export function changeLedger($: EngineInterface, change: (l: Ledger) => Ledger): Promise<void>
export function firstFill($: EngineInterface, now: number): Promise<void>
```

The store key is `facts`. `changeLedger` reads with `isVersioned`, writes with `ifVersion`, and tries again on a miss, at most 5 times. `firstFill` does nothing when the key is set. Otherwise it lists `<CLAUDE_CONFIG_DIR, or HOME/.claude>/projects/*/*.jsonl` with `$.fs.list`, takes the local day of each `mtimeMs` as `used`, and writes with `ifVersion: 0`. It never reads a file. File names in `names.files` are dropped from every day but today.

- [ ] **Step 1: Write failing tests**, one for each of these:
  - `mergeDelta` adds sums, keeps the larger top, and adds names; two deltas merged in either order give the same day.
  - Two overlapping turns of 10:00 to 10:30 and 10:15 to 10:45 give `busyMinutes` of 45.
  - A turn from 23:50 to 00:10 puts 10 minutes on each day.
  - `streaks`: used today and the 5 days before gives 6; used yesterday but not yet today still counts; a gap of one day ends it; the best streak survives the gap.
  - A prompt 31 minutes after the last one moves `stretchFrom`; one 29 minutes after does not.
  - Yesterday's `names.files` is empty after a merge today; the 61st day drops the oldest.
  - `parseLedger` gives null for `undefined`, `[]`, `'x'`, `{ v: 2 }` and a record with a field of the wrong type.
  - `changeLedger` with a store that refuses the first write applies the change to the newer value, so both sessions' counts are kept.
  - `firstFill` sets `used` from two folders of files, writes once, does nothing the second time, and gives a record with no `used` days when `$.fs.list` rejects.
- [ ] **Step 2: Run them; they fail** because `hooks/tally.ts` does not exist.
- [ ] **Step 3: Write `hooks/tally.ts`.**
- [ ] **Step 4: Run all tests and the type check; they pass.**
- [ ] **Step 5: Commit** as `context-band: facts: the saved record`.

### Task 2: Counting

**Files:** Create `hooks/count.ts`, `tests/count.test.tsx`. Modify `hooks/activity.ts`, `hooks/pace.ts`, `hooks/register.tsx` (calls only).

**Interfaces, consumed:** Task 1. **Produced:**

```ts
export function startCounting($: EngineInterface, isPerson: boolean): Promise<void>   // session.start and session.attach
export function noteTool(call: { tool: string; args: Record<string, unknown>; result: unknown; isError: boolean; isSubagent: boolean; ms: number }): void
export function notePrompt($: EngineInterface, text: string, origin: string): Promise<void>
export function noteTurnEnd($: EngineInterface, turn: { answer: string; durationMs: number; isSubagent: boolean; tokens: number }): Promise<void>
export function noteModel(model: string): void
export function noteState($: EngineInterface, status: 'busy' | 'waiting' | 'idle'): Promise<void>
export function noteBackground(ms: number): void
```

Names used in the record, so that Task 3 can read them:

- `sums`: `prompts`, `tools`, `added`, `removed`, `reads`, `created`, `firstOption`, `sorry`, `please`, `thanks`, `subagents`, `subagentMs`, `subagentReads`, `sessions`, `hops`, `promptWords`, `answers`, `answerWords`, `tokens`
- `tops`: `turnMs`, `subagentMs`, `backgroundMs`, `sessionsAtOnce`
- `best`: `filesInTurn`, `toolsInTurn`, `toolsInMinute`, `promptsInSession`, `editLines`, `promptWords`, `editsInRow`, `questionsInPrompt`, `answerWords`, `busyDay`

Rules: a session counts when a person can be at it, meaning `isInteractive` at `session.start`, or a surface other than none is attached (the apps run through the SDK, where `isInteractive` is false). Prompts count for the origins `composer`, `bridge`, `sdk` and `unclassified`, and not for slash commands. Time in the `waiting` state is taken out of a turn's working time and out of `turnMs`. `sessionsAtOnce` is the number of `live` sessions seen in the last 5 minutes. A `live` entry older than 30 minutes is removed.

- [ ] **Step 1: Write failing tests**, driving the plugin's own events through the test kit and reading the stored record:
  - A turn with two Edit calls (+3 −1 and +2 −0) and one Read gives `added` 5, `removed` 1, `reads` 1, `tools` 3.
  - A prompt of `Please fix this? Thanks!` gives `prompts` 1, `please` 1, `thanks` 1, and the stored JSON contains neither `fix` nor `Please`.
  - Prompts of origin `task-notification`, `scheduled-trigger` and `peer` give `prompts` 0.
  - A 10-minute turn that waited 6 minutes on the user gives `turnMs` of 4 minutes.
  - A subagent's turn adds to `subagentMs` and not to `turnMs`.
  - A session with no surface and `isInteractive` false stores nothing.
  - Every test in `tests/activity.test.tsx` and `tests/pace.test.tsx` still passes unchanged.
- [ ] **Step 2: Run them; they fail.**
- [ ] **Step 3: Write `hooks/count.ts`, and call it from the existing hooks.** `session.state` has no hook yet: add it in `count.ts` through a `hookCount(on: On): void` called from `register`.
- [ ] **Step 4: Run all tests and the type check; they pass.**
- [ ] **Step 5: Commit** as `context-band: facts: count what happens`.

### Task 3: The facts

**Files:** Create `hooks/facts.ts` (facts from the record), `hooks/trivia.ts` (fixed, clock and calendar facts), `tests/facts.test.tsx`.

**Interfaces, consumed:** Task 1's `Ledger`, with Task 2's names. **Produced:**

```ts
export type Kind = 'needs' | 'now' | 'mine' | 'trivia'
export type Fact = { id: string; kind: Kind; text: string }
export const countedFacts: (ledger: Ledger, now: number, session: string) => Fact[]
export const triviaFacts: (now: number) => Fact[]
export const clip: (text: string) => string        // at most 45 characters
```

Each row of the design's "Counted as Claude works" and "Clock, date and trivia" tables is one fact, with a stable `id`. Only facts whose `shows` condition holds are returned. `needs`: other sessions waiting. `now`: a milestone, a special minute, or a record whose `announced` is not today, from 7 days after `since`. `mine`: everything else that is counted. "Comparison" rows need the history their `shows` column names.

- [ ] **Step 1: Write failing tests:**
  - 14 prompts today gives no prompt fact; 15 gives `You sent 15 prompts today`.
  - An empty record gives no counted facts, and never `0` in any text.
  - 1 other session waiting gives `1 other session waits for your answer`; this session itself is not counted.
  - A record set 3 days after `since` gives no `now` fact; 8 days after, it gives one.
  - Over every hour of 2027 and 2028, every text from `triviaFacts` is at most 45 characters, and there are always at least 40 facts.
  - 12:34 gives `12:34, all in a row` as `now`; 12:35 does not.
  - Pi Day shows on 14 March only; Friday the 13th only on one.
  - No two facts share an `id`.
- [ ] **Step 2: Run them; they fail.**
- [ ] **Step 3: Write both files.** Time zones and the moon are worked out by arithmetic; the runtime may have no `Intl` time zone data.
- [ ] **Step 4: Run all tests and the type check; they pass.**
- [ ] **Step 5: Commit** as `context-band: facts: the facts themselves`.

### Task 4: Git and GitHub

**Files:** Create `hooks/lookups.ts`, `tests/lookups.test.tsx`.

**Interfaces, consumed:** Task 3's `Fact` and `Kind`, Task 1's `changeLedger`. **Produced:**

```ts
export type Lookup = { id: string; kind: Kind; find: ($: EngineInterface, now: number) => Promise<string | null> }
export const LOOKUPS: readonly Lookup[]            // the design's Git and GitHub tables
export function resetLookups(): void               // a new session or a reload
```

`find` answers from its cache while that is fresh, and never rejects. Times and limits are in the design's table "Git and GitHub". Commands run with an argument vector and no shell; `gh` runs with `GH_PROMPT_DISABLED=1` and `GH_NO_UPDATE_NOTIFIER=1`. GitHub answers, failures included, are cached in `ledger.github`, for 30 minutes. The kind is `needs` for reviews waiting, failed checks and approvals, and `mine` for the rest.

- [ ] **Step 1: Write failing tests**, with `process.run` answered by the test:
  - 5 changed files gives `5 files not committed`; 4 gives null.
  - Exit code 128 (not a repository) gives null for every git lookup.
  - `gh` with exit code 4 (signed out), a rejected call (not installed) and a timeout each give null, and a second `find` within 30 minutes runs no command.
  - A second session within 30 minutes reads GitHub's answer from the record and runs no command.
  - A slow git lookup that timed out is not run again in the session.
  - No argument of any command contains text from a prompt.
- [ ] **Step 2: Run them; they fail.**
- [ ] **Step 3: Write `hooks/lookups.ts`.** Try each command by hand, read-only, in this repository.
- [ ] **Step 4: Run all tests and the type check; they pass.**
- [ ] **Step 5: Commit** as `context-band: facts: git and GitHub`.

### Task 5: Rotation and the band

**Files:** Create `hooks/rotate.ts`, `tests/rotate.test.tsx`. Modify `hooks/register.tsx`, `types/index.d.ts` (`fact: string | null` in `PluginState`).

**Interfaces, consumed:** Tasks 1, 3 and 4. **Produced:**

```ts
export const FACT_MS = 20_000
export type Turn = { count: number; shown: { id: string; at: number }[] }
export const order: (pool: { id: string; kind: Kind }[], turn: Turn, now: number, random: () => number) => string[]   // ids, best first
export function startFacts($: EngineInterface): void
```

`order` follows the design's "Rotation" section: the first id that gives a text is shown. While a song plays, the rotation does not advance and looks nothing up. In the band, a playing song shows as today; otherwise the fact shows in the song's place as plain text with `wrap="truncate-end"`. `startFacts` is called where `startSpotify` is. When a record shows as `now`, its `announced` day is saved through `changeLedger`, so that no session announces it again that day.

- [ ] **Step 1: Write failing tests:**
  - With 1 `needs`, 10 `mine` and 10 `trivia`, 30 turns in a row (20 seconds apart) show the `needs` fact once (10-minute limit), and of the rest about two in three are `mine`.
  - With no `mine` facts, every turn still shows something.
  - No fact repeats until the others of its kind have been shown.
  - A `now` fact is first in the next turn, once; special minutes are at least 15 minutes apart.
  - A lookup that gives null is skipped in favour of the next id, in the same turn.
  - In the band: a playing song shows, and no fact; a paused song shows the fact, and no `⏸`; no Spotify shows the fact; a terminal session shows neither, and starts no timer.
- [ ] **Step 2: Run them; they fail.**
- [ ] **Step 3: Write `hooks/rotate.ts` and make the small edits.**
- [ ] **Step 4: Run all tests, the type check and `"$CLAUDE_CODE_EXECPATH" plugin validate plugins/context-band`; they pass.**
- [ ] **Step 5: Commit** as `context-band: facts: show them in the band`.

### Task 6: Trivia check, README, version

**Files:** Modify `README.md`, `.claude-plugin/plugin.json` (`version` 0.8.0, and the description), `hooks/trivia.ts` (corrections only).

- [ ] **Step 1: Check every fixed fact in `hooks/trivia.ts`** against a web source. Fix or remove any that a good source contradicts, and list them in the report.
- [ ] **Step 2: Update the README** as the design's "Done when" section asks, in the README's own style.
- [ ] **Step 3: Run all tests; they pass.**
- [ ] **Step 4: Commit** as `context-band 0.8.0: facts where Spotify's song was`.
