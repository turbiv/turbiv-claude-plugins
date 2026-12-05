# context-band

A band above the prompt in the Claude apps (desktop, VS Code, mobile).

![context-band: a crab with a badge of 2 and "2 shells running", then context fill, plan usage and the current Spotify track](docs/band-shells.webp)

With the count opened, the band lists each thing that runs:

![context-band: the band above, with a list under it of the two running shell commands](docs/band-shells-list.webp)

It shows:

- **What the session is running**, first, so you can tell a working session from an idle one. A small pixel crab acts it out (desktop and mobile; hover it and it waves; every few seconds it snaps its right claw; click it to poke it: it flinches, eyes wide under a `!`, and does a moment of its own act — the z's pop and it rubs an eye, it points down at the prompt when it waits on you, its thoughts scatter, sparks fly off the nail, the factory's needle slams into the red, the baton is fumbled; keep poking and from the third poke in a row it frowns and steams, from the fifth it turns red, glares and snaps its claw at you; after a few seconds without a poke it forgets):
  - a turn just ended: for five minutes the crab stays awake and waits on you, restless: it looks left, right and down at the prompt, taps its feet and beckons with its left claw, all to the pace of that turn (hopping from frenzy) as it winds down, `Idle`;
  - nothing, for five minutes or more: the crab sleeps tucked in, claws on the ground, breathing slowly under drifting z's, `Idle`;
  - the model thinking: it paces sideways back and forth, claw on its chin, thought dots going with it;
  - one tool: it hammers a nail on a block beside it, sparks flying on each strike;
  - only background work left: it cranks a little factory, its gauge swinging, the furnace glowing, a puff of smoke now and then;
  - waiting for your answer: it holds a magnifying glass up to its eye (the lens shows the eye twice its size, and it blinks), lowers it and a `?` pops up;
  - several things: it conducts them with a baton under a badge with the count, faster the more things run (a bar of four beats takes 2 s for two, down to 0.9 s from six); the count beside it opens a list of each one.

  Beside the crab, one thing reads as a few words for it: the Bash call's description (`Running the tests`), `Reading foo.ts`, `Agent: review the diff`, or `Thinking` while the model works with no tool running. Several read as how many and of what kinds, `3 running: 2 shells, 1 agent`.

  It counts the main turn's tool calls in flight and the background work that outlives them (background shells, subagents, monitors, workflows). Background work shows from the call that starts it (asked for, or moved there with ctrl+b) and leaves as soon as Claude Code reports it ended (completed, failed or stopped); the whole list is also refreshed at the end of each turn from the list Claude Code keeps of work still in flight.
- **How hard the session works**, acted out by the same crab in every mood but sleep. The pace is the output tokens (the answer, the thinking and the tool calls, subagents' too) of the last minute against the usual rate for the model:
  - 0, normal: the crab as above;
  - 1, busy (about 1.5x the usual): worried brows and a sweat drop, and every act goes faster: the walk, the hammer, the conducting, the crank; the waiting crab looks through its glass more nervously, the glass shaking and the eye blinking twice, and taps its foot;
  - 2, hyped (2x): steam; while thinking, gears turn in its head; at work it wipes its brow between strikes; the factory smokes more and money shows in its furnace; waiting, it puts the glass away, waves, hops and two `?` appear;
  - 3, frenzy (3x): it turns red and jitters, its eyes spin and sparks fly; thinking brings lightning; at work a second hammer strikes a second block in turn; the factory belches dark smoke and burns money, bills flying out of the chimney as ash; waiting, it jumps with both claws up and the `?` becomes `?!`;
  - 4, meltdown (4x or more): rainbow colours and ghost crabs, which act along; `!!` and red-hot nails at work, rays from its head while thinking, the factory's chimney on fire with money pouring out, a flashing siren on its head while waiting;
  - when the pace falls back from hyped or more, a crab at work, thinking or running several things pants and fans itself for a few seconds, then comes down one level at a time.

  Waiting and background work spend no tokens of their own, so their level is the pace as it fell just before: a question asked in the middle of a burst is asked in a hurry, and the crab calms as the minute passes.

  ![Every crab state: rows for idle, thinking, working, background, several and waiting; columns for the pace from calm to meltdown, then cooling down](docs/crab-states.png)

  The usual rate is learned, not set: only minutes in which the model actually wrote count, a burst counts for at most three times the usual rate, and each model has its own. It is kept between sessions in the plugin's own store (a small JSON file under your Claude Code configuration folder: numbers only, no prompts or replies; "What it saves and runs" below lists what else it keeps). Until the band has seen a model for a few minutes, it uses a guess of 2,500 tokens a minute. The level reads the stream as it arrives (about 4 characters to a token) and settles on the API's own count when each response ends.
- **Context fill**: a rounded bar and the percent, green below 40%, amber from 40%, red from 85%, then tokens used of the window. At each new reading the bar glides from the level it showed to the new one (at once under Reduce Motion).
- **What you spend**, decided per session from what the API reports:
  - on a Pro/Max subscription (its responses carry the 5-hour and 7-day windows): those windows, and when each resets;
  - on usage billing (an API key, or a pay-per-use Team/Enterprise seat signed in with claude.ai): the session's cost in USD,
    an estimate.

  A claude.ai login shows neither until its first response says which it is.
- **On the right, the Spotify song or a fact** (macOS only for the song). A song that is playing shows as before; it asks Spotify only when it is already running, every 5 seconds, so it never launches it. A paused song does not count. Otherwise a new fact shows every 20 seconds, cut with `…` if the band is narrow, after a sign for its kind: `⚑` needs you, `✦` just happened, `◆` your own numbers, `✱` trivia. The kinds:
  - counted as Claude works: `6 days in a row`, `Claude worked 2h 14m`, `+412 −98` lines changed today, `Top tool today: Bash, 212 times`;
  - git, for the current project: `5 files not committed`, `Mostly TypeScript: 64% of the code`, `Last commit: 2 hours ago`;
  - GitHub, through `gh`: `2 pull requests need you`, `Checks failed on your pull request`;
  - the clock, the calendar and trivia: `The moon is 82% lit right now`, `12:34, all in a row`, `Crabs can taste with their feet`, `Python is named after Monty Python`.

  A count that would be small or zero is not shown ("You sent 1 prompt today" never appears). Facts that need you (reviews waiting, failed checks, an approval, other sessions waiting) come first, every third turn while they are true, each at most every 10 minutes. Next come things that just happened: a new record, a milestone, a special minute. Of the rest, about two in three are your own numbers, each at most every 10 minutes, and the others trivia. The order is random, with none repeated until the others of its kind have had their turn. In a terminal session the band draws nothing: the terminal keeps its own status line.

## What it saves and runs

- It keeps counts and records, the days you used Claude and the minutes it worked, the time of your last prompt, the names of tools and models used (for 60 days), today's file names (for "Most edited today"), the ids of recent sessions and the latest answers from GitHub. They are in the plugin's own store, a small JSON file under your Claude Code configuration folder on this computer. That file is never sent anywhere.
- Words such as "please" and "sorry" are counted in your prompts and Claude's replies. The text of prompts and replies is never kept.
- Facts about the project run `git`, and facts about GitHub run `gh`, both read-only. `gh` uses your own sign-in. If `gh` is missing or signed out, its facts are hidden.
- The first time, it reads the dates (not the contents) of your old chat files, once, to work out the streaks.
- Terminal sessions are counted too, though the band is only drawn in the apps.
- Uninstalling leaves the saved file behind. To delete it: `rm ~/.claude/plugins/store/context-band_*.json`

## Install

```text
/plugin marketplace add turbiv/turbiv-claude-plugins
/plugin install context-band@turbiv-claude-plugins
```

Then `/reload-plugins` or start a new session.

## Develop

Run the tests from the repo root:

```sh
claude plugin test plugins/context-band
```

After changing the band, raise `version` in `.claude-plugin/plugin.json`, then
`claude plugin update context-band@turbiv-claude-plugins` and `/reload-plugins`: a session runs the installed copy, not
this folder. To skip reinstalling while you work, load it from the checkout with `CLAUDE_CODE_PLUGIN_DIRS` (see the
repo README).
