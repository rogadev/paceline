# paceline

A Claude Code mod that paces your usage limits and shows, at a glance, where every session stands, in a line above the prompt.

In the terminal, the line sits just above the prompt box:

![A Windows Terminal window running Claude Code on a project called api-server, partway through a task. The paceline line, outlined, sits just above the prompt box: the project and branch, the model, effort, today's budget bar with 5 of 14 points spent, the week at 63 of 100 with 3 days left, and the session time.](docs/paceline-terminal.svg)

In the Code tab of the Claude desktop app, it draws in a band above the prompt box:

![The Code tab of the Claude desktop app, partway through a task on a project called api-server. The paceline line, outlined, sits in a band just above the prompt box, here warning out ~Fri because the week is forecast to run out before it resets.](docs/paceline-desktop.svg)

![paceline in thirteen states: a fresh day, working through the day, the session time, most of the budget used, over budget, over budget by a whole day, a week forecast to run out, a session running low, the last day, an agent job, an /orc-loop run with its review batch, verbose with counting down and fast mode, and both limits](docs/paceline-states.svg)

Colors follow your terminal's palette, with fixed colors for the project name and for red. See [every state](#every-state) for what each one means.
```
paceline (dev) · Opus 5.5 · high · ▕██████░░░░░░░░│ T 8 / 14  W 43  S 12 · 59m
```

The bar is today's budget, with no label: full cells are what's left, and the `│` marker is an even day's share of the week. See [Today's bar](#todays-bar). `T 8 / 14` is today: 8 points spent of today's budget of 14. Once you go over, what tomorrow's budget drops to follows it: `T 17 / 14 → 13 tmrw`. `W 43` is how much of the week you've used, out of 100, and `S 12` is the same for the five-hour session. Each number turns from green to yellow to red as its budget or limit fills; the budget itself stays plain. If your current pace would use up a limit before it resets, a warning joins the end, `out ~Tue`: the week is forecast to run out on Tuesday. On a normal day, you never see it. See [Run-out warnings](#run-out-warnings).

Every point is 1% of your weekly limit, so today's figures and the week's add up. The whole line, and the usage figures in it, can be [rearranged in `paceline.json`](#configuration), with three presets to start from.

Your weekly limit resets on a fixed schedule, but Claude Code only tells you how much is left, not whether that's a lot or a little for the days remaining. paceline divides what's left by the days until the reset and gives you **today's budget**, then counts up how much of it you've used as you work. A light week gives you a big budget; a heavy one, a small budget.

paceline started as a Go status line, which is now retired. This mod carries it on: its segments come from the same math, checked against the Go line's test fixtures, but it installs as a plugin, draws in the band above the prompt, puts the project first, and says when a usage limit is about to run out.

## Install

In a Claude Code session in your terminal, add this repo as a marketplace, then install the plugin from it:

```
/plugin marketplace add rogadev/paceline
/plugin install paceline@paceline
```

Pick a scope when asked (user scope puts it in every session). The line appears above the prompt right away.

**Installed before the rename?** Until 2026-11-15 this repo was `rogadev/paceline-mod`, so an older install is `paceline@paceline-mod`, from a marketplace named `paceline-mod`. It keeps updating through GitHub's redirect to the new name, so nothing is broken. To point it at the new URL and keep the forecast's history (the plugin's saved data is tied to the marketplace name), replace `https://github.com/rogadev/paceline-mod.git` with `https://github.com/rogadev/paceline.git` in `~/.claude/plugins/known_marketplaces.json` and, if it's there, under `extraKnownMarketplaces` in `~/.claude/settings.json`, then run `claude plugin marketplace update paceline-mod`. Removing the old marketplace and installing `paceline@paceline` fresh also works, but the forecast then starts with no history and takes about a week to learn your hours again.

If you had the Go paceline MCP server (`paceline-mcp`) configured, remove it:

```
claude mcp remove paceline -s user
```

The mod now serves those tools itself. While a server named `paceline` is configured, it owns the `mcp__paceline__` tool names, so the mod's tools stay hidden: the band still draws, and the Go server keeps answering its own tools until you remove it.

To get new versions automatically, turn on auto-update for the marketplace: run `/plugin`, open the **Marketplaces** tab, select `paceline`, and choose **Enable auto-update**. Claude Code leaves it off for marketplaces outside Anthropic's own, and a marketplace can't turn it on for you. Without it, update from the **Installed** tab in `/plugin` with **Update now**.

Requirements:

- Claude Code v2.1.287 or later. Run `claude --version` to check.
- The line draws in the terminal and in the Code tab of the Claude Desktop app. The VS Code extension's chat panel and `claude -p` don't draw mods.

To hide the line for a while, click the `[-]` at the right end of the band, or press Ctrl+X then Ctrl+A. To remove it, uninstall the plugin from the **Installed** tab in `/plugin`.

## What each segment means

| Segment | Example | Shows |
|---|---|---|
| Project | `paceline (dev)` | The repository, or the folder outside one, in a color unique to the project, and the git branch. Always first. In a git worktree, which worktree: `paceline (worktree: agent-a40f)`. See [Worktrees and other repositories](#worktrees-and-other-repositories). |
| Open issues | `12 open` | How many issues are open on the repository's GitHub `origin`, when `gh` is installed and signed in. See [Open issues](#open-issues). |
| Model | `Opus 5.5` | The model. |
| Effort | `high` | The effort level, only when it's above `low` or `medium`. Verbose: `high effort`. |
| Fast mode | `fast mode` | Only while fast mode is on. |
| Usage | `▕██████░░░░░░░░│ T 8 / 14  W 43  S 12` | Today's bar, then today's points spent of today's budget, followed by `→ 11 tmrw` once you're over it, the week's use out of 100, and the session's, then `out ~Tue` when a limit is forecast to run out before it resets. `S` shows only when Claude Code reports a five-hour limit. From three days out, the week's figure turns bold. Its text comes from the [`usage` template](#the-usage-template). |
| Context | `ctx 72%` | Only when the context window is 70% or more full. |
| Progress | `loop ▰▰▰▰▱ #44 3/5` | Only while an agent reports a long job's progress. See [Progress bar](#progress-bar). |
| Loop | `loop ▰▰▰▱▱ #44 2/5` | Only during an `/orc-loop` run that doesn't report through the progress tools. See [Loop and batch](#loop-and-batch). |
| Batch | `7 issues · 2 reviews · ✓ ready` | Where the current dev -> main batch stands in deep-review, in repos that keep a review ledger. See [Loop and batch](#loop-and-batch). |
| Duration | `16m` | Session wall-clock time. Always last. |

**Today's budget** is the weekly percentage left at the start of the day, divided by the days from midnight to the reset. It stays fixed all day. Whatever you don't spend spreads over the remaining days. Today and the week are both in weekly percentage points, so `T 8 / 14` and `W 43` add up. Today's figure is colored by how much of today's budget you've used: green while you have room, yellow past 70%, and red past 85% or once you're over. The week's and the session's figures are colored the same way by how much of their limit is used. On the final day before the reset, the budget is everything left in the week.

### Today's bar

The bar leads the usage segment in the `compact` and `detailed` [presets](#presets). It has one cell per weekly point, against a `│` marker at the even daily share of 100 / 7, about 14 points.

- **Full cells** (cyan) are the budget you have left; **drained cells** (`░`) are what you've spent.
- **A budget above the even share** starts with full cells past the marker and a green `+6 saved` tag. You spend that surplus first, so the bar shortens and the tag shrinks.
- **A budget below the even share**, after overspending earlier in the week, shows the missing part as a faint red stretch (`▒`) before the marker.
- **Past the budget**, the numbers turn red, the full cells turn red and count the overage, and `→ 11 tmrw` shows what tomorrow's budget drops to. On the last day with no forecast (`"limits": "both"`), `out ~4pm` shows when the week runs out at today's pace instead.
- A bar longer than 28 cells scales down to fit, marker included.

**Project colors** come from a hash of the repository's folder name (or the folder's, outside a repository), mapped to one of 12 evenly spaced hues in the OKLCH color space, so every color is equally bright. A project keeps its color everywhere, including its subfolders, and it's the same color the Go paceline gives it.

### Worktrees and other repositories

When Claude runs `cd` during a session, the line follows it. It always names the repository rather than the folder, so you can tell which project you're looking at:

- **In a subfolder**, the line still shows the repository: `estimator (dev)`, not `src (dev)`.
- **In a linked git worktree**, it shows the repository the worktree belongs to, in that project's color, then the worktree's branch: `estimator (worktree: orc/epic-50)`. Claude Code's own `worktree-` branch prefix is left off, and a subagent's long id is cut to four digits: `estimator (worktree: agent-a40f)`.
- **In another repository**, it shows that repository's name, color, and branch.

Outside a repository, the line shows the folder. A repository at your home folder or above it, such as one for dotfiles, doesn't count, so the folders under it keep their own names.

### Every state

The image above shows the line as it draws, in color, for the states you'll see most. Each one in turn:

| State | What you see | Why |
|---|---|---|
| Fresh day | A full bar up to the `│` marker, `0/14` | Nothing spent yet, and the week is on pace, so the day's budget is the even share of about 14 points. |
| Working through the day | The bar drains, `5/14` in green | Spent points drain the bar. Green while you have room. |
| Session time | `2h12m` at the end of the line | How long this session has been running. It counts up as you work, from `2m` to `5h22m` and beyond. |
| Most of the budget used | `11/14` in yellow, the bar mostly drained | Yellow past 70% of the budget, red past 85%. |
| Over budget | A red bar and `17/14 → 13 tmrw` | The overage is counted, and tomorrow's budget shrinks to match. |
| Over budget by a whole day | A full red bar and `28/14 → 7 tmrw` | Twice the day's budget is spent, so tomorrow gets about half a day. |
| Week forecast to run out | `w 67/100 · out ~Fri` | At your recent pace the week ends before it resets. The warning replaces the days left. |
| Session running low | `s 72% · out ~10:15am` in red | The session segment is off by default; once it's on, a session forecast to run out says when. |
| The last day | `6/40 +20 saved · last day` | The budget is everything left in the week. With plenty left, this is the day to spend it if you need to. |
| Agent job | `loop ▰▰▰▱▱ #43 40%`, and `ctx 74%` | A long job's progress, from a regular loop or any agent that reports it, and the context warning from 70% full. See [Progress bar](#progress-bar). |
| An `/orc-loop` run and its review batch | `loop ▰▰▰▱▱ #44 2/5` and `7 issues · 2 reviews · ✓ ready` | [orc-pack](https://github.com/rogadev/orc-pack)'s `/orc-loop` shows one cell per issue, and the batch shows where the dev -> main batch stands in review. See [Loop and batch](#loop-and-batch). |
| Verbose, counting down, fast mode | `max effort · fast mode`, `8/14 left`, `week 36/100 left` | `verbose` and `countDirection` in [`paceline.json`](#configuration); fast mode comes from your settings. |
| Both limits | `s 22%` next to the week, no `out ~` | `"limits": "both"` skips the forecast and shows the line as the Go paceline does. |

The underlines and arrows in the image point at the part of the line each state is about; the arrows show the bar draining as you spend and filling with red past the budget. The image is generated from the mod's own renderer with fixed figures by `node docs/gallery/render.mts` (Node 23.6 or later), so it matches what the code draws; run it again after changing what a segment shows. The two window pictures at the top come from `node docs/gallery/windows.mts` the same way: the line is the renderer's, and the windows around it are mock-ups. In a terminal with colors turned off, the same text prints without color.

### Run-out warnings

Your session and weekly limits are separate, and usually neither is close to stopping you. paceline forecasts both and warns you only when one is on track to run out:

- **A limit that runs out before it resets says when**, at the end of the usage figures. For the week, that's `out ~Tue`, in yellow, while it's more than a day away, then the time, `out ~9pm`, in red, within a day. For the session, it's the time, `out ~3:45pm`, always in red. The `~` marks an estimate. If both are forecast to run out, only the sooner one shows. When the forecast says nothing runs out, no warning shows. Only with no forecast at all (`"limits": "both"`) does the week's last day show when the week runs out at today's pace.
- **On the week's last day, the out time is colored by how late it falls**: red before 5 p.m., yellow from 5 p.m. to 8 p.m., and green from 8 p.m., when the week is used up in the evening as planned. This applies to today's `out ~4pm` and to the week's warning when it lands on the week's last day. On earlier days the week's time stays red, and the Go paceline always shows today's in red.
- **The time rounds down**, to the hour for the week and to the quarter hour for the session, so it never promises more time than the forecast gives. If rounding down would give a time that's already past, the exact minute shows instead.
- **Otherwise, nothing shows.** A limit that lasts until it resets adds nothing to the line.
- **`{out}` places the warning.** It's in every preset; a [`usage` template](#the-usage-template) without `{out}` or `{out.in}` never warns.

The forecast learns when you work. Each refresh notes which hours of the day your usage goes up, over the last 14 days, so a 9-to-5 user's nights count for little and an agent running around the clock counts every hour. The weekly burn rate is today's average per hour of work, falling back to the week's average early in the day; the session uses its own five-hour window. Until a few days are recorded, every hour counts as an even chance of working.

On a plan with no five-hour limit, such as a verified Ultra account, Claude Code reports only the weekly limit. `S` then hides, and the forecast watches the week alone. paceline decides this from the readings, never from the plan's name.

If you use an API key instead of a subscription, Claude Code reports no rate limits, so the usage segment doesn't show. To skip the forecast, set `"limits": "both"` in [`paceline.json`](#configuration): no forecast warning shows, as in the Go line.

### How it differs from the Go status line

- **It draws above the prompt**, in the band mods share, not in the status line under it. A plugin can't set your status line, so the two can run side by side.
- **A compact layout.** It puts the project ahead of the model, [names the repository](#worktrees-and-other-repositories) rather than the folder, shows effort as the bare level, `high`, instead of `high effort`, folds the session, today, and the week into one [usage segment](#the-usage-template), `▕██████░░░░░░░░│ T 8 / 14  W 43  S 12`, and says when a limit [runs out early](#run-out-warnings). The `detailed` [preset](#presets) is closest to the Go line's today and week.
- **Rearrangeable.** `line` and `usage` in `paceline.json` choose the segments, their order, and the usage text. The Go line's `countDirection`, and the `session`, `today`, and `week` toggles, don't apply to the band.
- **Three segments of its own.** The [open-issue count](#open-issues) sits right after the project, and the [loop and batch](#loop-and-batch) segments sit after the others, before the duration. Only the mod draws them.
- **No prompt-cache warning yet.** The mods API doesn't report when the prompt cache expires, so the `cache cold` segment never shows.
- **Effort** comes from the latest turn. Until the first tool call or reply in a session, it falls back to the `effortLevel` for the session's model under `modelSettings` in your settings, then to the global `effortLevel`.
- **Fast mode** is read from the `fastMode` key in your settings, which may not match every way fast mode can be turned on.

## Configuration

paceline reads the same `~/.claude/paceline.json` (or `$CLAUDE_CONFIG_DIR/paceline.json`) as the Go paceline, so one file configures both. Every key is optional, and with none set you get the `compact` preset.

```json
{
  "preset": "compact",
  "line": "project issues model effort fast usage context cache progress loop batch duration",
  "usage": "{bar} T {today} / {budget}[ {tmrw}]  W {week}[  S {session}][  {out}]",
  "separator": " · ",
  "palette": "standard",
  "clock": "12h",
  "decimals": 0,
  "dropOrder": ["duration", "issues", "effort", "fast", "model", "batch", "loop", "progress", "project"],
  "thresholds": { "yellowAt": 70, "redAt": 85, "contextWarn": 70, "contextCritical": 85 },
  "segments": { "duration": true },
  "quietEfforts": ["low", "medium"],
  "projectSlots": { "website": 4 },
  "verbose": false,
  "limits": "auto",
  "issuesFormat": "%n open"
}
```

The mod reads the file on every refresh, so a change shows within 15 seconds. A key with the wrong type or range keeps its default, and a file that isn't valid JSON gives the defaults. To see why a value was refused, ask Claude to run the `get_forecast_debug` tool: its `configNotes` names each one.

### Presets

`preset` picks a starting `line` and `usage`. Set `line` or `usage` as well to change either one.

| Preset | Usage segment | Line |
|---|---|---|
| `compact` (default) | `▕██████░░░░░░░░│ T 8 / 14  W 43  S 12  out ~Tue` | Every segment. |
| `detailed` | `▕██████░░░░░░░░│ today 8 of 14 +6 saved · week 43/100, 4d left · session 12% · out ~Tue` | Every segment, with today's [bar](#todays-bar) and words. |
| `minimal` | `8/14 out ~Tue` | Usage, then the context and cache warnings. |

### The line

`line` names the segments to draw, in order, separated by spaces or commas: `project`, `issues`, `model`, `effort`, `fast`, `usage`, `context`, `cache`, `progress`, `loop`, `batch`, and `duration`. A segment you leave out never draws. Segments that only show some of the time, such as `fast` or `context`, still only show then.

`segments` still turns a segment off without editing `line`: `model`, `effort`, `fastMode`, `project`, `branch`, `context`, `cache`, `duration`, `progress`, `loop`, `batch`, and `issues`. Its `session`, `today`, and `week` keys are for the Go paceline; the band shows the session whenever there's a reading.

### The usage template

`usage` is the usage segment's text, up to 200 characters. Text is drawn dim; each `{variable}` brings its own color.

| Variable | Example | Shows |
|---|---|---|
| `{today}` | `8` | Points spent today. Counts up, and once over the budget, it's never equal to it. |
| `{budget}` | `14` | Today's budget, in plain text. |
| `{today.left}` | `6` | The budget left today. Counts down, and goes negative past the budget: `-3`. |
| `{today.pct}` | `57` | Percent of today's budget spent. |
| `{week}` | `43` | Percent of the weekly limit used. |
| `{week.left}` | `57` | Percent of the weekly limit left. |
| `{week.days}` | `4d left` | Days until the week resets, or `last day`. |
| `{session}` | `12` | Percent of the five-hour limit used. |
| `{session.left}` | `88` | Percent of the five-hour limit left. |
| `{session.reset}` | `3:40pm` | When the five-hour limit resets. |
| `{out}` | `out ~Tue` | When a limit runs out, if before it resets. See [Run-out warnings](#run-out-warnings). |
| `{out.in}` | `out in ~6h` | The same, as time from now. |
| `{saved}` | `+6 saved` | Today's budget above the even daily share. |
| `{tmrw}` | `→ 11 tmrw` | Tomorrow's budget, once you're over today's. |
| `{bar}` | `▕██████░░░░░░░░│` | Today's [bar](#todays-bar). |
| `{today.bar}` | `██████░░░░` | A gauge of today's budget spent, ten cells, colored like `{today}`. Full past the budget. |
| `{week.bar}` | `████░░░░░░` | A gauge of the weekly limit used, colored like `{week}`. |
| `{session.bar}` | `█░░░░░░░░░` | A gauge of the five-hour limit used, colored like `{session}`. |

- **Square brackets make a part optional.** `[  S {session}]` draws only when there's a session reading, so its `S` label goes with it. A variable with no value outside brackets draws nothing, and the text around it stays.
- **`|` starts a new segment**, drawn after the separator. A segment with no variable drawn in it is left out.
- **A backslash makes the next character literal**: `\[`, `\]`, `\{`, `\}`, `\|`, `\\`.

For example, `"usage": "{today.left} left of {budget}[ | {out.in}]"` reads `6 left of 14`, and adds `· out in ~6h` when a limit is forecast to run out.

### Other keys

- `separator`: the text between segments, 1 to 8 characters. Default `" · "`.
- `palette`: `"standard"`; `"colorblind"`, which draws green, yellow, and red as blue, orange, and bold vermilion; or `"none"`, which draws without color, keeping dim text gray.
- `clock`: `"12h"` (`3:40pm`) or `"24h"` (`15:40`).
- `decimals`: `0` or `1`, for the usage segment's figures; `{today.pct}` stays whole.
- `dropOrder`: when the line is wider than the window, whole segments are left out in this order until it fits; a segment not listed is never left out, and the line wraps instead. `[]` never leaves anything out.
- `thresholds`: `yellowAt` and `redAt` are the percent used at which the usage figures turn yellow and red. `contextWarn` and `contextCritical` are where the context warning appears and turns red. The Go paceline's `headroomGreen` and `headroomYellow`, in percent left, still work when `yellowAt` and `redAt` aren't set.
- `quietEfforts`: effort levels that don't need a label.
- `projectSlots`: pin a project to a color slot from 0 to 11.
- `verbose`: spell out the effort label, `high effort`, instead of the bare level, `high`.
- `limits`: `"auto"`, the default, warns of a limit forecast to run out before it resets; `"both"` skips the forecast, so `{out}` shows only the last day's run-out at today's pace. The Go paceline ignores this key.
- `issuesFormat`: the [open-issue](#open-issues) segment's text, with `%n` where the count goes: `"%n issues"` reads `12 issues`, and `"still %n issues open"` reads `still 12 issues open`. Up to 40 characters. A value without `%n` is ignored. The Go paceline ignores this key.
- `countDirection`: the Go paceline's; the band ignores it. Use `{today.left}` and `{week.left}` to count down.

The Go paceline reads only `segments`, `thresholds`, `countDirection`, `quietEfforts`, `projectSlots`, and `verbose`; every other key is the mod's own.

### Today's budget across sessions and tools

The budget is anchored at the first reading of each day. The mod keeps that anchor in its own plugin store, which every session on your machine shares. If the Go paceline has already anchored the same day and week in `paceline-day.json`, the mod uses that anchor instead, so both lines show the same budget. The mod never writes `paceline-day.json`.

## Progress bar

When an agent works through a long job on its own, such as a regular loop over a list of tasks, paceline shows how far along it is:

```
loop ▰▰▰▰▱ #44 3/5          one cell per step: done, active, skipped, blocked, pending
orc ▰▰▱▱ #42 review 55%     a planned run: weighted percentage, moving within a step
loop ▰▰▰ ✓ done             finished; hidden 30 minutes later
```

Any agent can report a run, under any name. [orc-pack](https://github.com/rogadev/orc-pack) uses it too: `/orc` reports the tasks of each run, and `/orc-loop` reports its batch of issues (orc-pack 1.14.0 and later), so both show here as they work.

The mod reads the same progress files as the Go paceline: `.git/paceline/progress-<session id>.json` for this session's run, or `.git/paceline/progress.json` for a writer outside Claude Code. In a linked worktree, this session's run goes in the main `.git` folder, so the bar stays when Claude moves between worktrees; the mod also reads both files from the worktree's own git directory. Agents write them through the mod's own tools, which take the same names, arguments, and answers as `paceline-mcp`, the Go paceline's MCP server. Any other tool can write the file too; see [Progress file format](#progress-file-format).

The mod serves these tools, each named `mcp__paceline__<name>`:

| Tool | Does |
| --- | --- |
| `progress_start` | Starts a run with its steps, weights, and stages |
| `progress_step` | Marks a step active, at a stage, or ended |
| `progress_label` | Changes the run's label |
| `progress_add_steps` | Adds steps when the plan grows |
| `progress_finish` | Ends the run as done or halted |
| `get_usage` | The five-hour session and weekly limits, from the session's live figures |
| `get_today_budget` | How much of today's budget is used and left; it never moves the day's anchor |
| `get_forecast_debug` | The forecast's inputs and result, for checking a wrong `out ~` time |

### Progress file format

Any tool can write this file. Write it through a temp file and a rename, so paceline never reads half of it.

```json
{
  "version": 1,
  "name": "orc",
  "phase": "running",
  "label": "",
  "steps": [
    { "id": "41", "label": "#41", "status": "done", "weight": 3 },
    { "id": "42", "label": "#42", "status": "active", "weight": 5,
      "stages": ["design", "build", "review", "commit"], "stage": "review" },
    { "id": "43", "label": "#43", "status": "pending", "weight": 2 }
  ],
  "updatedAt": "2026-10-06T10:15:00Z"
}
```

| Field | Required | Meaning |
|---|---|---|
| `version` | yes | Always `1`. |
| `name` | yes | Short name shown before the bar, such as `loop` or `orc`. |
| `phase` | yes | `running`, `done`, or `halted`. |
| `label` | no | Replaces the active step's label in the status, such as `review 2/3` or `planning`. |
| `steps` | yes | 1 to 50 steps, in order. Each has a unique `id`, a `label`, and a `status`: `pending`, `active`, `done`, `skipped`, or `blocked`. |
| `steps[].weight` | no | The step's size relative to the others, 0 to 1000. Missing or 0 counts as 1. |
| `steps[].stages`, `steps[].stage` | no | Up to 12 stages the step passes through, and the one it's in now. An active step counts the stages before its current one as finished. |
| `updatedAt` | yes | When the file was last written, as an RFC 3339 time. paceline uses it rather than the file's modified time, so a copied file doesn't look fresh. |

Text fields are at most 40 characters. paceline ignores a file that breaks any of these rules or is larger than 32 KB, and it strips control characters from every label before printing it. The percentage leaves out skipped and blocked steps, since the run won't do them.

## Loop and batch

Two segments the Go status line never had sit after the others, before the duration. Turn either off with `segments.loop` or `segments.batch`.

**Loop** draws a run of [orc-pack](https://github.com/rogadev/orc-pack)'s `/orc-loop` from `<git dir>/orc-loop/state.json` (in a linked worktree, the worktree's or the main folder's, whichever was written last): one cell per issue (green done, red blocked, dim skipped, cyan in flight, dim empty for the rest), then the phase.

```
loop ▰▰▰▱▱ #44 2/5          building issue 44, two of five settled
loop ▰▰▰▰▰ review 2/3       the second review round
loop ▰▰▰▰▰ ✓ done           finished; hidden 30 minutes later
```

`halted` shows in red, `planning` while it plans, and ` (paused)` once a build, review, or plan has gone six hours without writing the file. A run that reports through the progress tools (orc-pack 1.14.0 and later) draws in the [progress bar](#progress-bar) instead, so the loop segment hides.

**Batch** shows where the current dev -> main batch stands in code review: every commit from `git merge-base origin/main HEAD` to HEAD, and the reviews deep-review recorded for it in `tmp/reviews/ledger.jsonl`. It shows only when HEAD is on a branch other than `main`, the repo has `.claude/skills/deep-review/scripts/ledger.mjs`, `origin/main` exists, and the batch has a commit.

| State | Shows |
| --- | --- |
| No reviews | `7 issues · no review yet` (yellow) |
| Commits since the last review | `7 issues · review stale (+2 commits)` (yellow), or `review stale` when the reviewed commit was rebased away |
| Last review incomplete | `7 issues · 2 reviews · review incomplete` (yellow) |
| Blockers | `7 issues · 2 reviews · 1 blocker` (red) |
| Warnings | `7 issues · 2 reviews · 3 warnings` (yellow) |
| Ready | `7 issues · 2 reviews · ✓ ready` (green) |
| Anything else | `7 issues · 2 reviews · not ready` (yellow) |

The lead counts the distinct issues the batch's commits reference with `refs`, `closes`, `fixes`, or `resolves #N`, or the commits when none do. Working this out takes `git`, so the mod runs it only in such repos, and only when HEAD, `origin/main`, or the ledger changes. It runs in the background, so the segment can appear a moment after the rest of the line.

## Open issues

Right after the project, the line shows how many issues are open on the repository's GitHub `origin`, as `12 open` in dim text. Pull requests aren't counted. Change the words with [`issuesFormat`](#configuration), or turn the segment off with `"segments": { "issues": false }`.

The count comes from one `gh api graphql` call, so it needs the [GitHub CLI](https://cli.github.com/) installed and signed in (`gh auth login`). Without it, or outside a repository whose `origin` is on github.com, the segment doesn't show. The mod asks GitHub only:

- **When a session starts in the repository**, unless another session fetched the count in the last 10 minutes.
- **After a tool call that can change the count:** a shell command running `gh issue close`, `create`, `reopen`, `delete`, `transfer`, `list`, or `status`, `gh search issues`, or `gh pr merge`, or a GitHub MCP server's issue or merge tool. It waits 5 seconds and asks at most once every 30 seconds, so closing ten issues in a row costs one or two calls.

It never polls on a timer. Every session on your machine shares the last count per repository, so a count one session fetches shows in the others within 15 seconds. An issue closed in the browser, or by someone else, shows at the next session start or the next issue action. The segment costs no model tokens: the band is drawn by Claude Code, not sent to the model.

## What the mod can reach

A mod runs inside Claude Code with your permissions, so here is everything this one does. `claude plugin validate` on this folder lists the same calls.

- **Reads** your session's usage figures, model, working folder, and settings through the mods API.
- **Reads** `paceline.json` and `paceline-day.json` in your Claude config folder, and, in the repository you're working in, `.git/HEAD`, its branch and `origin/main` refs (and `packed-refs`), `.git/paceline/progress*.json`, `.git/orc-loop/state.json`, and, for the open-issue count, `.git/config`. In a repo that keeps a deep-review ledger, it also checks that `.claude/skills/deep-review/scripts/ledger.mjs` exists and reads `tmp/reviews/ledger.jsonl`.
- **Reads** the environment variables `CLAUDE_CONFIG_DIR`, `USERPROFILE`, and `HOME`, only to find your Claude config folder, and `GIT_DIR` and `GIT_WORK_TREE`, only to skip the batch segment when either is set.
- **Writes** `.git/paceline/progress-<session id>.json` in the main `.git` folder (or `progress.json` when the session has no id), only when an agent calls one of the progress tools.
- **Writes** to its own plugin store: today's budget anchor, which hours of the last 14 days your usage went up in, for the forecast, and the last open-issue count of each GitHub repository you work in.
- **Watches** tool calls and turns only to notice progress updates, the effort level, and issue actions, and answers calls to its own tools. It never changes, blocks, or approves any other tool call.
- **Starts** `git merge-base`, `git log`, and `git rev-list` only for the batch segment: only in repos that keep a deep-review ledger, off `main`, with a 1.5-second timeout each, repository hooks off, and only when HEAD, `origin/main`, or the ledger changed. A call that times out or won't start is tried again a minute later. With `segments.batch` off, it starts no git. The reasoning is in [docs/notes.md](docs/notes.md#running-git-for-the-batch-segment).
- **Starts** `gh api graphql` for the open-issue count, only in a repository whose `origin` is on github.com, at the times [Open issues](#open-issues) lists, with a 5-second timeout. That call is the mod's only network traffic, and it goes through your own `gh` login. With `segments.issues` off, it never starts `gh`. The reasoning is in [docs/notes.md](docs/notes.md#running-gh-for-the-open-issue-count).
- It calls no model.

Text from outside paceline (folder names, branch names, model names, and progress labels) is stripped of control characters, zero-width characters, and bidi overrides before it's drawn.

## Development

The mod is TypeScript that Claude Code loads directly, with no build step.

```
hooks/register.ts   the hooks module: events, and every call on the mods API
src/                the line itself: pace math, rendering, config, git, progress
test/               tests, and the Go paceline's fixtures copied as TypeScript
```

Run your working copy as your installed paceline. Claude Code reads a plugin from a local-folder marketplace straight from that folder, so an edit shows in the next session you start, or in an open one after `/reload-plugins`, with no release in between:

```sh
claude plugin uninstall paceline@paceline           # if you installed it from GitHub
claude plugin marketplace remove paceline
claude plugin marketplace add /path/to/your/clone
claude plugin install paceline@paceline
```

The plugin stays `paceline@paceline`, so its saved data, the forecast's history included, carries over. From then on every session runs whatever is in your working copy, unfinished edits too. To go back to releases, remove the marketplace and add `rogadev/paceline` again.

For a one-off check, `claude --plugin-dir ./paceline` loads the working copy into a single session. That copy keeps its own saved data, so the forecast starts with no history, and next to an installed paceline it loads the mod twice and can draw two bands.

Check it:

```sh
claude plugin validate .   # what the module hooks and calls, and anything the engine would refuse
claude plugin test .       # every *.test.ts file
tsc -p .                   # type check, once a session has loaded the mod and laid its types
```

[`docs/notes.md`](docs/notes.md) records what the mods platform can and can't do, where each figure comes from, and ideas not built yet. `.claude/CLAUDE.md` holds the working rules for agents.

`test/fixtures/` holds the Go paceline's `parity.json` and `progress.json` as TypeScript modules. The parity tests prove the mod renders exactly the bytes the Go paceline prints for every case. The Go repository is retired, so the fixtures are frozen: don't edit the cases by hand.

## License

MIT
