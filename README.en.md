# dsh-closeout

> Run this **before** you archive or delete an AI coding session: what still lives only on disk — can this session be closed?

> If it helps, a ⭐ star is appreciated. Bugs and requests: [open an issue](https://github.com/xinming-chenniang/dsh-closeout/issues) or email xinming-chenniang@qq.com.

A zero-dependency CLI plus a skill (agent instructions). **Two scopes, verdict first**:

| Subcommand | Answers | Looks at |
|---|---|---|
| `closeout` (default, = `closeout session`) | can **this session** be archived or deleted | dirty & unpushed repos, fresh scratch files; call count / day span / context are printed as a readout only |
| `closeout app` | can **DSH itself** exit; will the next start come up | running instances, pending-restart marker, session-store closure, profile bundle integrity |

> **No buttons/UI in this package** (since 2026-10-21): the composer buttons (continue / wrap-up / follow-suggestions /
> resend + closeout panel) live in the separate plugin `dsh-button`, which spawns this CLI and degrades gracefully
> when it is not installed.

```bash
npx dsh-closeout        # close this session: archive/delete verdict
npx dsh-closeout app    # close DSH itself: can I exit, what to confirm first
```

```text
closeout — pre-close checks · session ba7ea134 · 101 tool calls · 1 day(s) · last 2026-10-20 06:55
────────────────────────────────────────────
Verdict: ✗ archive is fine; do NOT delete — 2 item(s) still only live on disk

Session readout: no handoff file claims this session

Must handle: 2
  ✗ [仓库] D:\work\api → 1 modified / 2 untracked
      src/router.ts
      docs/plan.md
  ✗ [临时文件] D:\work\tmp → 12 file(s) written in the last 12h
      probe.ts  4 KB

Not checked (not the same as fine): 1
  · [本机门] rules-lock / root registry / rules-audit disabled: pass --local <workspace>
```

## Why

Things that actually happened in my own sessions:

1. A "scoped" `git add <file>` still carried another session's two lines inside that file into my commit.
2. A script exited `0` with empty output; I read "no error" as success and kept going.
3. The same script silently no-op'd under a scheduler because it had no BOM — `exit 0`, no log, nothing done.
4. By the 400th tool call I no longer remembered what was left undone; closing the window erased it.

The first three are disk facts, so they became a command. The fourth isn't, so the tool prints the session
length as a **readout** — it no longer argues about whether a handoff note is "deserved" (v0.9.0) — and can
still generate the handoff skeleton on request.

## Wrap-up flow (2026-10-21)

**Wrap-up** = ① sync (optional) → ② check (this tool) → ③ handoff (if needed) → ④ report (`--report`).
The older Chinese words «收口» (check step) and «收工» (sync step) are now steps of the same flow, not separate tools.

| Step | What | Entry |
|---|---|---|
| ① sync | commit as you go; push can wait | `tools/dsh-sync.ps1 status/push` (probed, never called) |
| ② check | uncommitted / unpushed / fresh scratch files / session readout | `closeout --zh` |
| ③ handoff | skeleton for the next session | `closeout --handoff --task <name>` |
| ④ report | four-section wrap-up report | `closeout --report` |
| ⑤ exit DSH | pending restart / unfinished sessions / profile integrity — **the other scope**, only when closing the whole app | `closeout app --zh` |

## Provenance

Not built from nothing. Three layers, spelled out so this does not later get called "all original":

1. **Handoff flow and template — borrowed.** From the `handoff` skill in
   [`shared-handoff-dsh`](https://www.npmjs.com/package/shared-handoff-dsh) (author ming, repo
   [eve1329/dsh-shared-handoff](https://github.com/eve1329/dsh-shared-handoff), MIT): evidence-driven handoff,
   "transfer state, proof, and the next decision", and the `progress` / `session-state` / `todo` /
   `verification` state-file layout. Flow and document shape only — **no code was copied**; this repo has zero
   dependencies and vendors nothing.
2. **The retired "should this session hand off?" criteria — borrowed from the author's local DSH workspace,
   then retired.** Those rules came from `tools/sessions-handoff.mjs` and `handoffs/README.md` (2026-10-14):
   300 calls, `--min-calls` 50, unfinished last turn, cross-day, context threshold. A 617-session review on
   2026-10-30 disproved them (300 calls is reached long after the context is already huge), and v0.9.0 removed
   them from the code: running closeout *is* the wrap-up, so the tool no longer judges whether one is needed.
   Only the ledger check survives, as a readout.
3. **Everything else belongs to this project**: disk-side checks (dirty / untracked / unpushed / freshly written
   scratch files), the three-tier verdict with a gate only on **deletion**, the `closeout app` checks (pending
   restart, profile integrity, running instances), and the "judge only, never act" boundary.

Run `closeout --explain` for the same answer from the tool itself (data sources, decision order, every override).
Maps: [docs/LINEAGE.md](docs/LINEAGE.md) (which sibling tool owns which decision) · [docs/BEHAVIOR.md](docs/BEHAVIOR.md) (rule → code → reproducible command).

## Compared to similar tools

| Tool | What it does | Relation |
|---|---|---|
| [`git-leave`](https://github.com/mrnossiom/git-leave) | Rust CLI (`git leave`): dirty worktrees, branches ahead of upstream, branches with no upstream; multithreaded crawl | **finer-grained on git hygiene** (per-branch). This tool only summarises per repo |
| [`pendector`](https://github.com/thaim/pendector) | Rust CLI: multi-directory scan, TOML config, JSON, Slack webhook | broader; this tool trades that for **zero install** (`npx`) and no config |
| Platform stop hooks (e.g. Claude Code's `decision: block`) | run a script when a session ends, can block the stop | a stronger form of "you cannot forget"; this tool is run on demand, triggered by the skill |
| Session-handoff plugins (`dsh-handoff*`) | export the session into a handoff document | complementary: they record *what happened*; this one reports what is still only on disk and builds the skeleton |

**What is not duplicated here**: the scratch-directory check, the session readout (calls / days / context),
and the deletion-only verdict. Everything else (dirty tree, unpushed commits) is git common sense.

### Neighbouring DSH plugins

| Plugin | What it does | Relation |
|---|---|---|
| [`shared-handoff-dsh`](https://www.npmjs.com/package/shared-handoff-dsh) | `handoff` + `task-id-bootstrap` skills plus a resident host half: repo-local task state (`.agents/state/tasks/<task-id>/`), per-turn snapshots and Auto Log, compaction guard; emits a paste-ready next-thread prompt | **complementary**: it tracks *where the task stands and how to resume*; this tool tracks *what is still only on disk before you close* |
| [`@ericality/dsh-handoff`](https://www.npmjs.com/package/@ericality/dsh-handoff) | `/handoff`: persist changes, save progress, emit a continuation prompt | same space (handoff), no disk check |
| `dsh-session-handoff` (community) | session handoff plugins, GitHub-installed | same space (handoff) |
| [`dsh-session-manager`](https://www.npmjs.com/package/dsh-session-manager) | delete / archive / move / tag sessions; delete is irreversible and always confirmed | **complementary**: it does the deleting; this tool gives the "can I close" evidence |
| [`dsh-archived-chats`](https://www.npmjs.com/package/dsh-archived-chats) | archive retrieval, bulk archiving, search, recycle bin | complementary: retrieval after archiving |
| `dsh-git` | npm 0.0.1 placeholder, in development: git panel + block dirty trees | closest competitor, **not released yet** |
| `dsh-turnsnap` | auto `[turnsnap]` commit per turn | overlaps on auto-commit, different goal |

**Scope**: dsh-closeout is a **close-out verdict tool**. It does not perform handoffs (use the handoff plugins),
delete sessions (use `dsh-session-manager`), auto-commit/push (use `dsh-sync` / `dsh-git` / `dsh-turnsnap`),
or restore archives (use `dsh-archived-chats`). It answers one question — *can I archive or delete this session* —
and prints a re-runnable checklist.

## What it checks

| Check | How | Why it stays valid |
|---|---|---|
| Uncommitted work | `git status --porcelain`, split into staged / modified / untracked; **only repos this session's own tool calls touched** (leftovers from other sessions are listed but not counted) | stable git plumbing + session attribution |
| Ahead / behind upstream | `git rev-list --left-right --count @{u}...HEAD`; unpushed commits are attributed by **commit time** vs this session | same; with no upstream it says so instead of implying "in sync" |
| Files this session wrote recently | window = this session's start (**earliest `turn/start`**, so every turn counts); attribution = paths written by this session's tool calls; `_`-prefixed dirs and `node_modules` / `_trash` / `.git` skipped, newest first | filesystem fact + session attribution |
| Session length & how it ended | DSH session store: **event counts and timestamps only** (calls / day span / `usage.totalTokens`) — printed as readouts, never part of the verdict | no parsing of message bodies |
| Handoff already written? | the `原会话：session-...` line inside `handoffs/*.md` | machine contract, readout only |
| Workspace gates (optional) | `--local <dir>`: `rules-lock` / `hygiene-structure` / `rules-audit` | per-workspace rules are never hardcoded |
| Host-side runtime state (background jobs / terminals / pending approvals) | not readable from outside — they live in the host process | reported as **not checked**, never as fine |

It deliberately does **not** parse message bodies, read your notes app, or modify anything. Read-only.
Unfinished work *inside the conversation* (promises not kept, open decisions) is therefore out of scope:
the closeout skill's step 1.5 makes the agent list those four categories explicitly.

## Install

```bash
npx dsh-closeout                          # one-off
npm i -g dsh-closeout && closeout --zh    # global command
```

Installing as a skill: **do not clone the repo into `skills/`** — there is no `SKILL.md` at the repo root
(it lives one level down, in `skills/closeout/`), and agents only scan `<skills>/<name>/SKILL.md`.
That mistake fails silently: the skill is never discovered and nothing reports an error.

```bash
git clone https://github.com/xinming-chenniang/dsh-closeout /tmp/dsh-closeout
mkdir -p ~/.dsh/skills/closeout
cp /tmp/dsh-closeout/skills/closeout/SKILL.md ~/.dsh/skills/closeout/
```

With the skill installed, saying "wrap up" or "I'm about to close this session" makes the agent run the unified flow:
**sync (optional) → check → handoff (if needed) → report → only then close**.

## Usage

```bash
closeout                                  # close this session (default); auto-discover repos
closeout --repo ../api --repo ../web      # explicit (repeatable)
closeout --temp ./scratch --hours 6       # custom scratch dir + force a fixed 6h window
closeout --session <id>                   # default: $DSH_SESSION_ID, else the most recent one
closeout --local D:\dsh                   # also run that workspace's own gates
closeout --handoff --task "wrap up"       # write a handoff skeleton
closeout --report                         # print a wrap-up report skeleton
closeout --cwd D:\dsh --report            # inspect another working directory
closeout app                              # close DSH itself: runtime / pending restart / sessions / profile
closeout app --local D:\dsh --json        # same workspace gates, machine-readable
closeout --json | --strict | --zh | --help
```

Two entry points only (since 0.9.4): `closeout` (session) and `closeout app`. The `handoff` / `report` subcommands were removed — handoff files and reports are artifacts the close-out decides on by workspace shape, not separate entries; the `--handoff` / `--report` flags remain.

Exit codes: `0` finished (must-handle items included), `1` with `--strict` and something must be handled,
`2` bad arguments.

### Closing DSH itself (`closeout app`)

A separate scope from the session check. It looks at four outside facts and **only gates what would break the
next start**:

1. running instances (process count + memory; read-only, kills nothing);
2. pending-restart marker (`dsh-plugin-restart/pending-restart.json` — config changed, not yet in effect);
3. last restart result (`restart-result.json` — `ok` / `phase`; anything but `ok:true + relaunched` is a must-handle item);
4. session store (sessions written in the last N minutes, sessions whose last turn never completed);
5. profile bundle integrity (bundles resolvable, `link:` targets present — a break here means "won't boot").

Verdicts: `do NOT exit yet` (a must-handle item) / `safe to exit; confirm N thing(s) first` / `safe to exit`.
Runtime state is a reminder, never a blocker — exiting is exactly what ends it. Host-memory state (background
jobs, terminals, pending approvals) cannot be read from outside, so it is reported as *not checked*, not as fine.

### Handoff skeleton

`closeout --handoff --task <name>` writes `~/.dsh/handoffs/（进行中）<YYYYMMDD>-<name>.md` (override with `--handoffs`,
print only with `--dry-run`). Seven sections: **goal / what was done / current state / key files / open items /
open questions / rollback**. It fills what it already knows — session title (goal), session id, call count,
context tokens, day span, dirty repos and their files (key files) — and leaves *what was done / open items /
open questions / rollback* to the session itself. It never overwrites an existing note unless you pass `--force`.

### Wrap-up report

`closeout --report` prints a four-section skeleton (verdict / what was done / current state / open items / rollback).
`--report-out <file>` writes it to disk. Shared facts come from the same collector as the handoff skeleton, but the
report deliberately **omits the `原会话：` line** so the handoff ledger never mistakes it for a handoff note.
A "sync" section probes `tools/dsh-sync.*` and prints the commands — it never calls them.
`--cwd <dir>` inspects another working directory (default: cwd; the desktop client can use `--cwd-from-session`).

## License

MIT.
