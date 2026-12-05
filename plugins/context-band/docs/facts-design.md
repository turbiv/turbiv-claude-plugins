# Band facts: design

Status: approved on 4 December 2026, built on 4 and 5 December 2026 as version 0.8.0.

## What and why

The right-hand end of the band shows Spotify's current song. For people without Spotify, or with nothing playing, that spot is empty. It will show short fun facts instead, one at a time, such as "6 days in a row" or "Crabs can taste with their feet". The user picked the facts from a list of 324; the 113 chosen ones are at the end.

**Goals**
- Something fun and varied to glance at while Claude works, with a few useful nudges among it ("2 pull requests need you").
- Every number is true, or the fact does not show.
- No noticeable cost: no slow commands on a timer, no repeated scans.

**Not goals**
- Other music players, sounds, animations, settings to choose facts, syncing between computers.

**It fails if** it shows a wrong number, nags, makes a session feel slower, or asks anyone to sign in.

## What the user decided

- Facts show when Spotify is not playing.
- "Reviews waiting" never shows at 0. The same goes for every count that would read 0.
- If `gh` is missing, signed out or fails, its facts silently do not show. There is no setting for it.
- When there is no saved record yet (first install, or the first update that has this feature), the plugin fills in what it can once. It never scans again.
- The list of facts at the end.

## Approaches

Where the numbers come from:

1. **Count as Claude works, plus one quick first fill from the dates of old chat files (chosen).** Counting costs almost nothing, and the first fill makes streaks right from day one. Other records and comparisons still start on the day of install.
2. **Read all old chats once.** Would fill in more, but means opening private conversations (2.6 GB on the user's Mac; reading just their timestamps took 16 seconds), in a format that can change.
3. **Start from zero.** Simplest, but a long streak would read "1 day in a row".

The user asked for a one-time first fill without repeated scans. Reading only file dates gives that: it took under 0.1 seconds for all the chat files on the user's Mac.

## How it behaves

The points marked † are my calls, not the user's.

**When it shows.** A song that is playing shows as today. Otherwise the spot shows facts. A paused song counts as not playing, so `⏸` and its title no longer show †. In a terminal session the band still draws nothing.

```
🦀 Idle  ·  🧠 ■■■■□□□□□□□□ 31%  ·  62k / 200k                 Claude worked 2h 14m
🦀 Idle  ·  🧠 ■■■■□□□□□□□□ 31%  ·  62k / 200k     Crabs can taste with their feet
```

**Rotation** †
- A new fact every 20 seconds, as plain text in the song's place, cut with `…` if the band is narrow.
- Boring numbers never show. Each count has a smallest number worth showing, in its `shows` column: "You sent 24 prompts today" starts at 15, so "You sent 1 prompt today" never appears. Nothing boring is needed as a filler, because trivia always has something to show.
- The order of priority: facts that need the user, then things that just happened (a record, a milestone, a special minute), then the user's own numbers, then trivia. The first two take turns as described below. Of the other turns, about two in three go to the user's own numbers when there are any worth showing, and the rest to trivia, the clock and the calendar. Each of the user's own numbers shows at most every 10 minutes, or the same few would fill the band.
- Random order within each kind, and none comes back until the others of its kind have had their turn.
- Facts that need the user (reviews waiting, failed checks, an approval, other sessions waiting) take every third turn while they are true, but each one at most every 10 minutes. Files not committed and commits not pushed are ordinary facts: they are nearly always true while Claude works, so they would nag.
- Records start after 7 days of use, so that the first week does not announce one after another. A new record takes the next turn, at most once a day for each record. After that it is an ordinary fact ("now and then" in the `shows` column).
- Milestones take the next turn when they happen.
- Facts true for only a minute (12:34, a time that reads the same backwards, the clock hands overlapping) take the next turn, at most one every 15 minutes.
- When a song stops, a new fact shows at once, never the one from before the song.
- A fact with nothing to say is skipped. The `shows` column at the end gives each one's condition.

**What "today" covers** †. All projects and sessions on this computer, terminal sessions included, by the computer's local date. Facts that say "here" or "this project" are about the current folder.

**How some numbers are worked out** †
- *Claude worked*: the minutes of the day in which at least one main turn was running, in any session. Time a turn spends waiting for the user's answer or permission does not count, here and in every other turn length. Nor does time the computer sleeps: in an app session that is where the facts' own timer stood still, in a terminal session any 15 minutes in which nothing at all happened. Two sessions at once count once, so it can never pass 24 hours. A map of the day's 1,440 minutes, merged across sessions, is enough.
- *Lines changed*: lines added and removed by Claude's Edit and Write calls, subagents included. Files changed by shell commands are missed.
- *Days in a row*: days with at least one prompt. Today does not break the streak before its first prompt.
- *Who counts*: only interactive sessions. Automated runs (`claude -p`, SDK scripts, scheduled tasks) add to nothing. The builder checks how to tell them apart; where it cannot be told, the session does not count.
- *Milestones* count from install, and say so, because older prompts are unknown: "Prompt 1,000 since the crab came". Each is announced once on the computer, on the day it is reached.
- *A session*: one session id. A reload of the plugin is not another session; `/clear` and `/resume` are.
- *3 hours without a break*: the user's prompts, in any session, with no gap over 30 minutes. It hides once the last prompt is over 30 minutes old.
- *GitHub*: "pull requests need you" covers all of GitHub. The check and approval facts are about the pull request of the current branch; the others are about the current project or the user's account, as their text says.
- *Other sessions wait for your answer*: each session notes when it starts and stops waiting on a question. A note older than 30 minutes is ignored, so a closed session does not count for long.
- *Words such as "please" and "sorry"*: English words, counted in prompts and in Claude's final answers.

## Saved data

Everything goes through the plugin's own store (`$.store`, the documented storage, shared by all sessions on the computer).

- Saved: counts for each of the last 60 days †, with the names of the tools and models used, lifetime totals, records, recent session ids, GitHub's latest answers, and today's file names for "Most edited today", which are cleared when a new day starts.
- Never saved: the text of prompts or replies. They are only counted, in memory.
- Each session gathers its counts in memory and merges them into the store when a turn ends †, using the store's versioned write (`ifVersion`) and trying again on a conflict, so that sessions do not overwrite each other.
- If a save fails, the band carries on and those counts may be lost.

**First fill.** When the store has no record for facts, one session claims the job (`ifVersion: 0`) and reads the names and dates of the chat files in Claude Code's `projects` folder, never their contents. Only main chats are read, not subagents' files. That sets the days in a row and the best streak, nothing else. Claude Code deletes old chats (after 30 days by default), so the best streak can start out too low. If the folder cannot be read, counting starts from today.

## Git and GitHub

Nothing runs on a timer. A git or GitHub fact is looked up only when its turn comes; if it does not answer in time, the next fact shows instead.

| | Looked up again | Gives up after |
|---|---|---|
| Git | after 5 minutes † | 5 seconds, then not again in that session |
| Slow git: lines in the project, TODO notes, biggest commit | once a day in each session † | 5 seconds, then not again in that session |
| GitHub | after 30 minutes, shared by all sessions through the store | 10 seconds †, then again after 30 minutes |

GitHub runs as `gh` with prompts turned off, and reads only. Git and GitHub facts are only looked up in an app session, where the band is drawn.

## Left to the builder

- File layout. New code goes in new files; `register.tsx` gets only small edits, because two other features are being built in it at the same time. A module may hook an event only once, so counting is called from the hooks that `activity.ts` and `pace.ts` already have, as `wake` is.
- How to find Claude Code's folder for the first fill, on macOS and Linux. On Windows, skip it.
- The wording of singular forms ("1 day in a row") and of long numbers.

## Done when

- The facts rotate as above, and the song still shows while it plays.
- Tests cover the rotation, the hiding rules, streaks over midnight, merging from two sessions, and a missing or signed-out `gh`. They pass with `claude plugin test plugins/context-band` from the repo root.
- The kept trivia has been checked against web sources.
- The README describes the facts, what is saved and where, that word counts are taken from prompts, that `git` and `gh` are run, and how to delete the saved file after uninstalling.

## Decided while building

What you would notice:

- A pull request's approval shows on the day it was given, not until it is merged.
- "Commits not pushed" hides in a project that has no copy on a server: every commit would count.
- "Mostly TypeScript" shows only from half of the code.
- "You reviewed 5 pull requests" became "You gave 5 code reviews": GitHub counts reviews, and one pull request can have several.
- A `git` or `gh` lookup that takes over 2 seconds loses its turn. Its answer shows later.
- An interrupted answer does not count towards Claude's words. Time spent waiting for you is taken out of subagents' time too, but not out of background jobs.
- There are at least 35 trivia, clock and calendar facts at any hour. The plan said 40, which the approved list does not hold.
- "Pull requests need you" counts only reviews asked of you in person, and no drafts.

Inside the code:

- GitHub answers about a project are saved under a short code made from its folder and branch, so no project name is saved. They are dropped after a day.
- The record of the busiest day is kept where the day's minutes are merged.
- Background jobs are timed from their start and end, as nothing reports their length. Tool calls are not timed.
- Names inside the code tell records, milestones and special minutes apart.
- Smaller findings of the reviews were left as they are where the effect is rare and small, such as the hour of a clock change.

How it was built:

- The build plan was not sent for a separate approval before the work began.
- Two faults in the saved record, found in its review, were fixed in the next step instead of at once.
- The last step (README, wording, version) was reviewed together with the whole change.
- The last three fixes, a few lines each, had no review of their own. Two of them have tests that fail without them; the third is a README sentence.

## The facts

Numbers are examples.

### Counted as Claude works (42)

| Fact | Comes from | Shows |
|---|---|---|
| 6 days in a row | days with a session | from 3 days |
| Claude worked 2h 14m | length of each turn today | from 30 minutes |
| +412 −98 | lines Claude changed today | from 100 lines changed |
| Longest turn today: 38m | length of each turn | from 10 minutes |
| You sent 24 prompts today | prompts today | from 15 |
| Top tool today: Bash, 212 times | tool calls, MCP tools left out | from 50 times |
| 9 subagents helped today | subagents | from 3 |
| Most edited today: register.tsx, 17 times | file edits | from 5 times |
| Claude wrote a novel's worth this week | output tokens | only when true |
| Best recent streak: 12 days | days with a session | only when longer than the current one |
| Busiest day yet: 5h 02m | length of each turn | only on a new record |
| Twice as busy as last Friday | length of each turn | only when true |
| Today's peak: 4 sessions at once | sessions | only from 2 |
| Prompt 1,000 since the crab came | prompts | only at round numbers |
| 2 other sessions wait for your answer | sessions | only above 0 |
| 3 hours without a break | time since a pause | only above 2 hours |
| Claude opened files 214 times today | Read tool calls, subagents included | from 50 times |
| Claude created 7 new files today | Write tool results that made a new file | from 5 |
| You took Claude's first option 7 times | answers to Claude's questions today that match option 1 | only from 3 times up |
| Claude said sorry twice today | counted in Claude's answers, only the count is kept | from 2 times |
| You said please 6 times today | counted in your prompts, only the count is kept | from 3 times |
| Most files changed in one turn: 23 | different files in one turn's Edit and Write calls | on a new record, then now and then |
| Most actions in one turn: 148 | tool calls per turn | on a new record, then now and then |
| Fastest minute yet: 31 actions | tool calls per minute in one session | on a new record, then now and then |
| Longest chat yet: 88 prompts | prompts per session | on a new record, then now and then |
| Biggest single edit yet: 640 lines | lines changed in one Edit call | on a new record, then now and then |
| Your longest prompt yet: 412 words | word count of each prompt, pasted text included | on a new record, then now and then |
| Most edits in a row to one file: 19 | file names of Edit calls, in order | on a new record, then now and then |
| Most questions in one prompt: 7 | question marks in each prompt, only the count is kept | on a new record, then now and then |
| Longest reply yet: 1,830 words | word count of each answer, only the count is kept | on a new record, then now and then |
| Your prompts are longer than usual | average words per prompt, today and last 30 days | only when longer by 20% or more |
| Claude is chattier than usual today | average words per answer, today and last 30 days | only when up by 20% or more |
| Tuesdays are your busiest day so far | average prompts for each day of the week | after 4 weeks of data |
| More Opus, less Sonnet than last week | model used for each turn | only when the mix changed |
| 3 more sessions with the crab make 500 | sessions counted so far | only just before a round number |
| Thank-you number 100 since the crab came | prompts with a thank-you, only the count is kept | only at round numbers |
| Subagents worked 1h 10m in total today | length of each subagent's run, added up | only from 5 minutes up |
| Longest subagent job today: 22m | length of each subagent's run | from 10 minutes |
| Subagents opened 340 files for Claude | Read calls made by subagents today | from 50 |
| Longest background job today: 19m | time from start to end of background commands | from 10 minutes |
| You opened 7 sessions today | session starts | only from 3 up |
| You hopped between sessions 31 times today | prompts sent in another session than the one before | only from 5 up |

### Git (10)

| Fact | Comes from | Shows |
|---|---|---|
| 5 files not committed | git | from 5 |
| 3 commits not pushed | git | from 3 |
| A year ago today: Fix the login page | git history | only on such days |
| 41,870 lines in this project | git's line count for all text files | always, in a git repository |
| Mostly TypeScript: 64% of the code | file endings and sizes in git | only when code files are found |
| 15 branches in this project | count of local git branches | from 5 |
| Biggest commit: 96 files at once | git history, files per commit | from 20 files |
| Deepest file is 9 folders down | paths of the files git tracks | from 6 folders |
| 23 TODO notes live in the code | git's text search | from 5 |
| Last commit: 2 hours ago | date of the last commit | always, in a git repository |

### GitHub (6)

| Fact | Comes from | Shows |
|---|---|---|
| 2 pull requests need you | GitHub | only above 0 |
| Checks failed on your pull request | GitHub | only while failed |
| Your pull request was approved | GitHub | only for a new approval |
| 148 pull requests merged here | gh, merged pull requests | from 10 |
| You gave 5 code reviews this week | gh, your reviews by date | from 3 |
| 940 GitHub contributions in a year | gh, your contribution calendar | from 100 |

### Clock, date and trivia (55)

| Fact | Comes from | Shows |
|---|---|---|
| A group of crabs is called a cast | fixed | always |
| The year is 92% done | the date | always |
| It's already Saturday in Tokyo | the clock and time zones | only when Tokyo is a day ahead |
| 12:34, all in a row | the clock | only at 12:34 |
| 22:22, four of a kind | the clock | only at 11:11 and 22:22 |
| 13:31 reads the same backwards | the clock | only at such times |
| The moon is 84% lit right now | worked out from the date | always |
| The clocks change this Sunday | time zone rules on the computer | only in the week before a clock change |
| The weekend starts in 5 hours | the clock and the date | only on the last day before the weekend |
| 1.8 billion seconds since 1970 | the clock | always |
| The clock's hands overlap right now | the clock | only in the 22 minutes a day when they do |
| The next leap year is 2028 | the date | only outside leap years |
| Crabs have ten legs, counting the claws | fixed | always |
| Crabs can taste with their feet | fixed | always |
| Crabs have teeth in their stomachs | fixed | always |
| A crab can grow back a lost claw | fixed | always |
| Some crabs walk forwards, not sideways | fixed | always |
| Crab shapes have evolved at least five times | fixed | always |
| A Japanese spider crab can span 3.7 metres | fixed | always |
| Coconut crabs can climb trees | fixed | always |
| Hermit crabs line up to swap shells | fixed | always |
| Boxer crabs carry sea anemones as gloves | fixed | always |
| Yeti crabs farm bacteria on their claws | fixed | always |
| Christmas Island built a bridge for crabs | fixed | always |
| Horseshoe crabs are older than the dinosaurs | fixed | always |
| An octopus has three hearts and blue blood | fixed | always |
| Starfish have no brain, just a nerve ring | fixed | always |
| The first computer mouse was made of wood | fixed | always |
| You can still visit the first website | fixed | always |
| Python is named after Monty Python | fixed | always |
| The first JavaScript took ten days to write | fixed | always |
| Java was first called Oak | fixed | always |
| A 1947 computer log has a real moth taped in | fixed | always |
| The first hard drive held less than 4 MB | fixed | always |
| The @ in email addresses dates from 1971 | fixed | always |
| The internet's first message was just "LO" | fixed | always |
| The first .com name was symbolics.com | fixed | always |
| Apollo's moon computer had 4 KB of RAM | fixed | always |
| Git hosted its own code within a week | fixed | always |
| The first webcam watched a coffee pot | fixed | always |
| Rust's unofficial mascot is a crab: Ferris | fixed | always |
| PHP first meant Personal Home Page | fixed | always |
| Web error 418 means "I'm a teapot" | fixed | always |
| It is the Year of the Horse | the date in the Chinese calendar | always; the animal changes at Lunar New Year |
| Today's date, 20261231, is a prime number | the date written as year, month, day | only on days when it is prime |
| This month has five Fridays | the date | only in months with five Fridays |
| Full moon tonight: bigger tides for crabs | moon phase worked out from the date | only on full moon days |
| Friday the 13th: the crab crosses its claws | the date | only on a Friday the 13th |
| Only 4 Mondays left this year | Mondays after today until 31 December | only in December, while 2 or more are left |
| Happy New Year: 365 fresh days | the date; 366 in a leap year | only on 1 January |
| Earth is closest to the Sun this week | the date | only 2 to 5 January |
| Leap day: the next one is in 2032 | the date | only on 29 February |
| The web turns 38 today | years since 12 March 1989, when the web was proposed | only on 12 March |
| Pi Day: 3.14159265 | the date | only on 14 March |
| Spring starts today, or autumn down south | date of the March equinox | only on the March equinox, 19 to 21 March |
