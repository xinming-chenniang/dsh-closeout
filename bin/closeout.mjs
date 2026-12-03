#!/usr/bin/env node
/**
 * closeout —— 关会话之前的体检。
 *
 * v0.2 相对 v0.1 的三处改动（都是被实际使用逼出来的，不是功能堆砌）：
 *
 *   1. **答案先行**：输出第一行是判断（能不能结束 / 归档 / 删除），清单只是依据。以前输出「3 个警告」，
 *      但被问的问题是「我该不该关」。
 *   2. **接上会话**：读 DSH 会话库的**元数据**（调用次数 / 跨天 / 上下文峰值），作为**读数**印在结论下方。
 *      **只读事件类型与时间，不读对话正文。**
 *   3. **能出交接件**：`--handoff` 直接生成骨架，把工具已知的事实（会话 id、次数、跨天、
 *      未提交的仓、临时文件）填进「当前状态」一节，只留「做了什么 / 未决 / 回滚点」给人。
 *
 * 零依赖 · 跨平台 · Node ≥ 18（会话那项需 ≥ 22，低版本自动降级并**显式说明**）。
 *
 * 用法：
 *   closeout                                   # 自动发现当前仓库 + ./tmp + 当前会话
 *   closeout --local D:\dsh                    # 额外跑工作区自己的门（规则锁 / 根级登记 / 规则审计）
 *   closeout --session <id> --handoffs ./handoffs
 *   closeout --handoff --task 收尾工具           # 生成交接件骨架
 *   closeout --zh | --json | --strict | --help
 *
 * 退出码：0 = 跑完了（有必须处理项也返回 0）；1 = 加了 --strict 且存在必须处理项；2 = 参数错误。
 */
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync, realpathSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { collect, conclude } from '../lib/checks.mjs'
import { collectApp, concludeApp } from '../lib/app.mjs'
import { buildActions, verdictOf } from '../lib/matrix.mjs'
import { collectRecap } from '../lib/recap.mjs'
import { defaultSessionsDir, locateSession } from '../lib/session.mjs'
import { TEXT, render, renderRecap } from '../lib/render.mjs'
import { buildHandoff, safeName, writeHandoff } from '../lib/handoff.mjs'
import { buildReport } from '../lib/report.mjs'
import { resolveArtifactOut } from '../lib/workspace.mjs'
import { labelFor } from '../lib/labels.mjs'
import { parsePorcelain, gitStatus, discoverRepos } from '../lib/git.mjs'
import { listRecentFiles } from '../lib/files.mjs'

export { parsePorcelain, gitStatus, discoverRepos, listRecentFiles, collect, conclude }

/* ---------------------------------------------------------------- 参数 */

/**
 * @param {string[]} argv
 * @returns {object}
 */
export function parseArgs(argv) {
  const o = {
    scope: 'session',
    repos: [], temp: [], hours: 12, hoursExplicit: false, json: false, strict: false, zh: false, help: false,
    session: null, sessionsDir: null, handoffs: null, scheduleFile: null,
    local: null, handoff: false, task: null, force: false, dryRun: false, cwdFromSession: false,
    cwd: null, report: false, reportOut: null, explain: false, withApp: true, recap: false,
    recentMinutes: 15, maxSessions: 20, appName: 'DeepSeek Harness', profile: null, restartDir: null, restartMaxAge: 7,
  }
  let args = argv
  // 子命令：`session`（默认）/ `app`。放在最前面，别的参数照旧。
  // 0.9.4 起 `handoff` / `report` 子命令删除：产物照旧能产，改用开关（--handoff / --report）。
  // 故意**报错**而不是静默忽略 —— 脚本里留着旧写法会一直以为自己在产交接件。
  const REMOVED = { handoff: '--handoff', report: '--report' }
  const removedError = (name) => new Error(
    `subcommand '${name}' was removed in 0.9.4: use 'closeout ${REMOVED[name]} …' instead (see closeout --help)`,
  )
  if (args.length > 0 && REMOVED[args[0]]) throw removedError(args[0])
  const SUBCOMMANDS = ['session', 'app']
  if (args.length > 0 && SUBCOMMANDS.includes(args[0])) {
    o.scope = args[0] === 'app' ? 'app' : 'session'
    args = args.slice(1)
  }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    const next = () => {
      const v = args[++i]
      if (v === undefined) throw new Error(`missing value for ${a}`)
      return v
    }
    if (a === '--repo' || a === '--repos') o.repos.push(next())
    else if (a === '--temp') o.temp.push(next())
    else if (a === '--hours') { o.hours = Number(next()); o.hoursExplicit = true }
    else if (a === '--session') o.session = next()
    else if (a === '--sessions-dir') o.sessionsDir = next()
    else if (a === '--handoffs') o.handoffs = next()
    else if (a === '--schedule-file') o.scheduleFile = next()
    else if (a === '--local') o.local = next()
    else if (a === '--handoff') o.handoff = true
    else if (a === '--task') o.task = next()
    else if (a === '--force') o.force = true
    else if (a === '--dry-run') o.dryRun = true
    else if (a === '--cwd-from-session') o.cwdFromSession = true
    else if (a === '--cwd') o.cwd = next()
    else if (a === '--report') o.report = true
    else if (a === '--report-out') o.reportOut = next()
    else if (a === '--explain') o.explain = true
    else if (a === '--recent-minutes') o.recentMinutes = Number(next())
    else if (a === '--max-sessions') o.maxSessions = Number(next())
    else if (a === '--app-name') o.appName = next()
    else if (a === '--profile') o.profile = next()
    else if (a === '--restart-dir') o.restartDir = next()
    else if (a === '--restart-max-age') o.restartMaxAge = Number(next())
    else if (a === '--json') o.json = true
    else if (a === '--no-app') o.withApp = false
    else if (a === '--recap') o.recap = true
    else if (a === '--strict') o.strict = true
    else if (a === '--zh' || a === '--cn') o.zh = true
    else if (a === '--help' || a === '-h') o.help = true
    else if (REMOVED[a]) throw removedError(a)
    else if (SUBCOMMANDS.includes(a)) throw new Error(`subcommand must come first: closeout ${a} [options]`)
    else throw new Error(`unknown argument: ${a}`)
  }
  if (!Number.isFinite(o.hours) || o.hours <= 0) throw new Error('--hours must be a positive number')
  if (!Number.isFinite(o.recentMinutes) || o.recentMinutes <= 0) throw new Error('--recent-minutes must be a positive number')
  if (!Number.isFinite(o.maxSessions) || o.maxSessions <= 0) throw new Error('--max-sessions must be a positive number')
  return o
}

const HELP = `closeout — checks you want to run before archiving or deleting an agent session,
or before closing DSH itself.

  closeout [session] [options]   session self-check (default)
  closeout app [options]         app self-check (closing the whole DSH)

  (0.9.4: the handoff / report subcommands are gone — use --handoff / --report instead)

session options:
  --repo <dir>        repository to check (repeatable; default: cwd, or its direct children that are repos)
  --temp <dir>        directory of scratch files (repeatable; default: ./tmp when it exists)
  --hours <n>         force a fixed scratch-file window in hours
                      (default: since this session segment started — see --explain)
  --session <id>      session to inspect (default: $DSH_SESSION_ID, else the most recently written one)
  --sessions-dir <d>  DSH session store (default: ~/.dsh/sessions)
  --handoffs <d>      handoff ledger to check against
                      (default: <workspace>/handoffs, else ~/.dsh/handoffs/<workspace>/)
  --schedule-file <f> schedule store; active tasks still bound to a session are reported
                      (default: ~/.dsh/storages/schedule.json, or $DSH_HOME)
  --handoff           write a handoff skeleton (great with --task <name>)
  --task <name>       handoff file name segment (default: basename of cwd)
  --force             overwrite an existing handoff file
  --dry-run           print the handoff skeleton instead of writing it
  --cwd-from-session  use the session's recorded cwd as the working directory
                      (the desktop client cannot read cwd from the event window)
  --explain           print how this tool decides (data sources, order, every override)
  --no-app            skip the app-side rows (close / restart DSH); the ladder loses two rungs
  --recap             reorient instead of judging: the goal, how many times the direction
                      changed, what you last touched. READS MESSAGE TEXT (user messages only,
                      local printout, writes nothing). Not a search/replay tool: for recovery
                      across sessions/agents use chsum or reinstate
  --report            print a wrap-up report skeleton (stdout only)
  --report-out <f>    write the report to this file (relative paths resolve against the
                      workspace root, NOT the cwd)

app options (closing DSH itself):
  --app-name <s>      process image to look for (default: DeepSeek Harness)
  --profile <dir>     DSH profile to verify (default: the most recently changed one)
  --restart-dir <d>   where dsh-plugin-restart keeps pending-restart.json
  --restart-max-age <n>  a restart result older than n days is reference only (default: 7)
  --recent-minutes <n> readout only: how many sessions were written within n minutes (default: 15)
                       (no longer a criterion — 2026-12-04)
  --max-sessions <n>  how many recent sessions to decompress (default: 20)

shared options:
  --local <dir>       also run that workspace's own gates (rules-lock / hygiene-structure / rules-audit)
  --cwd <dir>         working directory to inspect (default: cwd)
  --json              machine-readable output
  --strict            exit 1 when something must be handled
  --zh                Chinese labels
  --help              this text
`


/* ---------------------------------------------------------------- 自述 */

/** 读自己的版本号：--explain 输出的第一行要能对上 npm 上的版本。 */
function selfVersion() {
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    return JSON.parse(raw).version || 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * `--explain`：把「数据从哪来、按什么顺序判、每条怎么覆盖」打成一段可复读的文本。
 * 目的不是文档，而是**让工具回答关于它自己的问题** —— 用户不需要记住阈值和分支。
 */
export function explainText(opts) {
  const v = selfVersion()
  if (!opts.zh) {
    return `closeout ${v} — how this works (--explain)

What it is
  A read-only judge. One run answers either "can this session be archived or deleted?" (default scope)
  or "can the whole DSH app be closed?" (closeout app).
  A third, non-judging entry closeout --recap answers "what am I even doing?": the goal, how many
  segments the work went through, what you last touched. It only serves wrapping up: no search,
  no replay, no cross-session or cross-agent recovery (use chsum or reinstate for that).

Where the facts come from (all read-only)
  git    git status --porcelain; rev-list --left-right --count @{u}...HEAD
  files  files under --temp newer than this session segment's start; when --hours N is given,
         newer than N hours instead (node_modules/.git/_trash/__pycache__/.venv/dist/build skipped)
  session event METADATA in ~/.dsh/sessions: call count, turns, peak tokens, last turn reason,
          first/last/segment-start timestamps, depth/parent. This tool does NOT read conversation
          text; the only exception is --recap (user messages only, printed locally, nothing written)
  attribution  tool/call **arguments** only (write/edit file_path, absolute paths in pwsh write
          commands): decides which repos / scratch files belong to THIS session, so another
          session's leftovers are listed but never counted. Message bodies are never read.
  ledger <workspace>/handoffs (else ~/.dsh/handoffs/<workspace>/): whether a handoff file already
          claims this session (an '原会话：' line). Reported as a readout, never as a criterion.
  gates  --local <dir>: that workspace's rules-lock / root-registry / rules-audit, only if present

Decision order (one run, five rungs — stop / archive / delete / close DSH / restart DSH)
  Session axis (stop -> archive -> delete, each rung gated by the ones before it):
    stay    something must come back to THIS session (e.g. a schedule bound to it)    -> no stop
    archive a handoff ledger entry you will have to come back for                     -> no archive
    disk    things this session left that only live on disk (dirty repo / untracked
            / unpushed / new scratch files)                                            -> no delete
  App axis (independent of the session axis):
    exit    closing now would leave you unable to get back in (broken profile / a
            bundle that will not load)                                                 -> no close
    restart the last restart did not recover / restarting would stall                 -> no restart

  Unanswered questions ("is the user still waiting on an answer?") are NOT judged
  automatically (2026-12-04, user decision) — the tool cannot read intent.

  Session length (calls / days / context) and the handoff ledger are READOUTS, not criteria.
  Running closeout already means you are wrapping up, so this tool does not answer "does this
  session need a handoff?". The old 300-call / unfinished-turn / goal-blocked / cross-day criteria
  were retired on 2026-11-30 (disproven by a 617-session review on 2026-10-30); see
  ~/.dsh/lessons/working-practices.md.

Every judgement has an override
  --hours N · --temp/--repo · --handoffs DIR · --local DIR · --json (machine readable)
  --strict (exit 1 when something must be handled)

Where the artifacts go (workspace contract)
  A workspace root is the first directory up from cwd that has handoffs/; when no directory on the way
  up has one, it is the nearest directory with AGENTS.md or .git.
    has handoffs/   -> the artifact is a HANDOFF (7 sections + an '原会话：' line); written into that ledger
    no  handoffs/   -> the artifact is a REPORT (6 sections, no '原会话：' line); stdout only unless --report-out
  One workspace yields one artifact, so "a skill that produces two documents" does not happen.
  --report-out resolves against the workspace root, never the cwd (v0.6 used the cwd: a report written
  while standing in tmp/<task>/ landed in a scratch directory nobody reads).
  --handoff / --report stay explicit overrides; with neither, this tool writes no file.

What it deliberately never does
  It does not commit, push, delete, restart, or edit anything (except the files you explicitly ask for
  with --handoff / --report-out). It gives you a verdict, a list and copy-pasteable next steps.
`
  }
  return `closeout ${v} —— 行为自述（--explain）

它是什么
  只读判定器。跑一次，回答两件事之一：「这个会话能不能归档 / 删除」（默认口径），
  或者「整个 DSH 能不能退出」（closeout app）。
  另有一条**非判定**入口 closeout --recap：回答「我在干嘛」——目标、换过几次段、现在到哪。
  它只服务收尾这一件事：**不做检索、不回放、不跨会话、不跨 agent**（那些用 chsum / reinstate）。

数据从哪来（全部只读）
  git    git status --porcelain；rev-list --left-right --count @{u}...HEAD
  文件   --temp 里写于「本会话起点」之后的文件；显式给 --hours N 时改为 N 小时内
         （跳过 node_modules/.git/_trash/__pycache__/.venv/dist/build）
         本会话起点 = 最早一条 turn/start（多轮会话覆盖全部轮次；没有则退到 end-seed / 创建时间）
  会话   ~/.dsh/sessions 里的**事件元数据**：调用次数、轮数、token 峰值、末尾 reason、首末/本段起点时间、depth/parent
         —— **本工具不读对话正文**；唯一例外是 --recap：只读**用户消息**、只在本机打印、不写盘
  归属   只读 tool/call 的**参数**（write/edit 的 file_path、pwsh 写命令里的绝对路径）：
         判断哪些仓 / 临时文件是**这个会话**弄的；别的会话留下的照实列出但不计入 —— 正文不读
  台账   <工作区>/handoffs（没有则 ~/.dsh/handoffs/<工作区名>/）：是否已有声明本会话的交接件（认「原会话：」一行）
         —— 只作**读数**，不作判据
  本机门 --local <dir>：该工作区的 规则锁 / 根级登记 / 规则审计，文件存在才跑
  定时任务 ~/.dsh/storages/schedule.json（或 --schedule-file）：**仍绑在会话上**的 active 任务
          （target.kind=session）列进「必须处理」（拦「结束会话」：投递只会进这个会话，人一走就没人看）

判定顺序（一次跑出五步阶梯：结束 / 归档 / 删除 / 关闭 DSH / 重启 DSH）
  会话轴（结束 → 归档 → 删除，后一步包含前一步的门槛）：
    stay    有东西必须回到**本会话**才能办（如仍绑在本会话上的定时任务）→ 不许结束
    archive 有将来要回来处理的交接件（台账没理清 / 缺状态段）        → 不许归档
    disk    有本会话留下、只活在磁盘上的东西（脏仓 / 未跟踪 / 未推 / 临时文件）→ 不许删除
  应用轴（与会话轴独立，互不级联）：
    exit    关了就可能回不来（profile 坏 / bundle 装载不了）        → 不许关闭
    restart 上次重启没恢复好 / 这批改动重启后有风险                  → 不许重启

  「还有没有悬空的问题在等人回答」**不自动判**（2026-12-04 用户定）：工具读不懂意图，
  这一条留给人自查。

  会话长度（调用次数 / 跨天 / 上下文）与台账有无，都只是**读数**，不参与结论：
  跑收尾本身就是在交接，所以本工具不回答「该不该写交接件」。
  300 次 / 末尾未收口 / goal blocked / 跨天 四条判据 2026-11-30 退役
  （2026-10-30 全库 617 会话复核已证伪，证据见 ~/.dsh/lessons/working-practices.md）。

每条判据都能覆盖
  --hours N · --temp / --repo · --handoffs DIR · --local DIR · --json（机读）
  --strict（有必须处理项时退出码 1）

产物落在哪（工作区契约）
  工作区根 = 从 cwd 往上，第一处有 handoffs/ 的目录；没有就取最近的 AGENTS.md / .git 那层。
    有 handoffs/  → 产物形态是**交接件**（七节 + 「原会话：」行），写进那个台账
    没有          → 产物形态是**收尾报告**（六节，无「原会话：」行），默认只打到 stdout，--report-out 才写盘
  一个工作区只产出一份 —— 所以「一个技能产出两份文档」不会发生。
  --report-out 的相对路径解析到**工作区根**，不是 cwd（v0.6 用 cwd：在 tmp/<任务>/ 里收尾，
  报告就落进那个没人读的一次性目录）。
  --handoff / --report 仍是显式覆盖；两个都不给，本工具不写任何文件。

它故意不做什么
  不提交、不推送、不删除、不重启、不改文件（除非你显式要 --handoff / --report-out）。
  它给的是「结论 + 清单 + 可复跑的下一步」，不是替你执行。

来源
  阈值与四条交接判据已退役（见上）；交接件的流程与模板来自 shared-handoff-dsh（MIT）。
  详见 README「来源与借鉴」。
`
}

/* ---------------------------------------------------------------- main */

function main(argv) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (e) {
    process.stderr.write(`closeout: ${e.message}\n`)
    process.exit(2)
  }
  if (opts.help) {
    process.stdout.write(HELP)
    process.exit(0)
  }
  if (opts.explain) {
    process.stdout.write(explainText(opts))
    process.exit(0)
  }

  const cwd0 = opts.cwd ? resolve(opts.cwd) : process.cwd()
  // `--recap` 是另一条入口：回答「我在干嘛」，不回答「能不能关」。
  // 它**读会话正文**（体检不读），所以先处理、直接退出，不跑任何磁盘体检。
  if (opts.recap && opts.scope !== 'app') runRecap(opts, cwd0)
  // 2026-11-12（用户批）：cwd 里有 tools/rules-audit.js 就**自动**跑本机门（规则锁 / 根级登记 / 规则审计）。
  // 原来只有显式 --local 才跑 —— 实测结果是"D:\dsh 的规则审计基本没在收尾时跑过"，等于没有。
  // 显式 --local 仍优先（可指向别的工作区）；app 模式不跑本机门。
  if (!opts.local && opts.scope !== 'app' && existsSync(resolve(cwd0, 'tools', 'rules-audit.js'))) {
    opts.local = cwd0
  }
  if (opts.scope === 'app') runApp(opts, cwd0)
  runSession(opts, cwd0)
}

/**
 * 复盘（`--recap`）：从这个会话自己的话里重建「目标 → 换过几次方向 → 现在到哪」。
 *
 * 与体检的分工写在 `lib/recap.mjs` 顶部：体检不读正文，复盘**读**（只取用户消息）。
 * 输出只在终端打印；`--json` 时才把结构化结果交给调用方；不写任何文件。
 */
function runRecap(opts, cwd0) {
  const t = opts.zh ? TEXT.zh : TEXT.en
  const sessionsDir = opts.sessionsDir ? resolve(cwd0, opts.sessionsDir) : defaultSessionsDir()
  const wantId = opts.session ?? process.env.DSH_SESSION_ID ?? 'last'
  const located = locateSession(sessionsDir, wantId)
  if (!located.entry) {
    const msg = `closeout: 找不到会话 ${wantId}（在 ${sessionsDir} 里）\n`
    if (opts.json) process.stdout.write(JSON.stringify({ scope: 'recap', ok: false, reason: 'session-not-found' }, null, 2) + '\n')
    else process.stdout.write(msg)
    process.exit(1)
  }
  const recap = collectRecap(located.entry.file, { cwd: cwd0 })
  if (opts.json) {
    const payload = {
      scope: 'recap',
      ok: recap.ok,
      reason: recap.reason ?? null,
      session: located.entry.id ?? wantId,
      cwd: cwd0,
      title: recap.title,
      startedAt: recap.startedAt,
      lastAt: recap.lastAt,
      calls: recap.calls,
      turns: recap.turns,
      files: recap.files,
    }
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n')
    process.exit(recap.ok ? 0 : 1)
  }
  if (!recap.ok) {
    process.stdout.write(`closeout: ${recap.reason}\n`)
    process.exit(1)
  }
  process.stdout.write(renderRecap({ ...recap, sessionId: located.entry.id ?? wantId }, t, {
    color: process.stdout.isTTY === true,
    sessionId: located.entry.id ?? wantId,
  }) + '\n')
  process.exit(0)
}

/** 关本会话的自检（默认口径）：会话读数 + 该目录的磁盘事实 + 关闭/重启两道。 */
function runSession(opts, cwd0) {
  const t = opts.zh ? TEXT.zh : TEXT.en
  const r = collect(opts, cwd0)
  const v = conclude(r)
  // 应用轴（关闭 / 重启）在同一趟里一起判 —— 五步阶梯要一次给全（2026-12-04 用户定）。
  // local 传 null：会话口径已经跑过本机门，不要在应用侧再跑一遍。
  const rApp = opts.withApp === false ? null : collectApp({ ...opts, local: null, excludeSession: r.session?.id ?? null }, cwd0)
  const actions = buildActions(r, rApp)
  const level = verdictOf(actions)
  const at = (name) => actions.find((a) => a.action === name)
  const verdictText = level === 'stay-open'
    ? t.verdictStayOpen(v.kinds.stay)
    : level === 'no-archive'
      ? t.verdictNoArchive(v.kinds.archive)
      : level === 'no-delete'
        ? t.verdictNoDelete(v.kinds.disk)
        : level === 'no-exit'
          ? t.verdictExit(at('exit')?.blockers.length ?? 0)
          : level === 'no-restart'
            ? t.verdictRestart(at('restart')?.blockers.length ?? 0)
            : t.allPass

  const payload = {
    verdict: level,
    verdictText,
    // v0.10：blockers 保留为会话轴总数（旧消费者不炸），新增按门槛分段的计数与五步阶梯。
    blockers: v.blockers,
    blockersByKind: v.kinds,
    actions: actions.map((a) => ({
      action: a.action,
      state: a.state,
      level: a.level,
      blockers: a.blockers.map((b) => ({ label: labelFor(b.id), text: b.text, next: b.next ?? null })),
      checks: a.checks.map((b) => ({ label: labelFor(b.id), text: b.text })),
    })),
    // 应用轴用到的读数（关闭/重启那两行是怎么算出来的），--no-app 时为 null
    app: rApp ? { sessions: rApp.app.sessions, profile: rApp.app.profile, restart: rApp.app.restart } : null,
    cwd: r.cwd,
    hours: r.hours,
    repos: r.repos,
    temp: r.temp,
    session: r.session,
    sessionInfo: r.sessionInfo,
    handoff: { exists: r.handoff.exists, dir: r.handoff.dir },
    workspace: r.workspace,
    must: r.must.map((m) => ({ label: labelFor(m.id), text: m.text, next: m.next ?? null })),
    glance: r.glance.map((m) => ({ label: labelFor(m.id), text: m.text, next: m.next ?? null })),
    fine: r.fine.map((m) => ({ label: labelFor(m.id), text: m.text })),
    skipped: r.skipped.map((m) => ({ label: labelFor(m.id), text: m.text })),
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n')
  } else {
    process.stdout.write(render(r, t, level, verdictText, { color: process.stdout.isTTY === true, actions }) + '\n')
  }

  if (opts.handoff) {
    const text = buildHandoff(r, { task: opts.task ? safeName(opts.task) : undefined, workspaceRoot: r.workspace?.root })
    if (opts.dryRun) {
      process.stdout.write(`\n===== 交接件骨架（--dry-run，未写盘）=====\n\n${text}\n`)
    } else {
      const w = writeHandoff(r.handoff.dir, text, {
        task: opts.task ? safeName(opts.task) : undefined,
        force: opts.force,
        workspaceRoot: r.workspace?.root,
      })
      if (w.written) process.stdout.write(`\n已写交接件：${w.path}\n`)
      else if (w.reason === 'exists') process.stdout.write(`\n交接件已存在，未覆盖（要覆盖加 --force）：${w.path}\n`)
      else process.stdout.write(`\n交接件写失败：${w.reason}（${w.path}）\n`)
      // 形态提示：工作区没有台账时，交接件落在全局工作区分目录里 —— 那是给"确实要交接"用的，
      // 只想要一份结论存进项目，报告才是对的形态。
      if (r.workspace && r.workspace.shape === 'report') {
        process.stdout.write(`（本工作区没有 handoffs/ 台账，交接件写进了全局工作区分目录；只留一份结论请用 --report --report-out <文件>）\n`)
      }
    }
  }

  if (opts.report) {
    const text = buildReport(r, v, { task: opts.task ? safeName(opts.task) : undefined, workspaceRoot: r.workspace?.root, actions })
    if (opts.reportOut) {
      // v0.7：相对路径解析到**工作区根**。v0.6 解析到 cwd —— 在 tmp\<任务>\ 里收尾时，
      // 报告就落进那个一次性目录，然后既没人引用、也不会被 tmp 清扫带走。
      const out = resolveArtifactOut(opts.reportOut, { workspaceRoot: r.workspace?.root ?? cwd0 })
      try {
        // 落点可能在工作区根下一个还不存在的子目录（如 docs/）—— v0.6 直接 writeFileSync 会抛栈，
        // 而这正是"验证没跑完"的典型：写失败还留着一条成功的错觉。这里建父目录，失败也明说。
        mkdirSync(dirname(out), { recursive: true })
        writeFileSync(out, text)
        process.stdout.write(`\n已写收尾报告：${out}\n`)
      } catch (e) {
        process.stdout.write(`\n收尾报告写失败：${e && e.message ? e.message : e}（${out}）\n`)
        process.exitCode = 1
      }
      if (r.workspace && r.workspace.shape === 'handoff') {
        process.stdout.write(`（本工作区有交接件台账 ${r.handoff.dir} —— 交接件才是该产出的形态，报告不参与台账；确需留结论再保留这个文件）\n`)
      }
    } else {
      process.stdout.write(`\n===== 收尾报告（--report，未写盘）=====\n\n${text}`)
    }
  }

  if (opts.strict && level !== 'safe-all') process.exit(1)
  process.exit(0)
}

/**
 * 关闭 DSH 的自检（app 口径）：能不能退、退之前有什么只活在运行态里、下次启动会不会起不来。
 * 只读：不杀进程、不改配置、不写文件。交接件与报告是「关本会话」的产物，这里不做。
 */
function runApp(opts, cwd0) {
  const t = opts.zh ? { ...TEXT.zh, ...TEXT.app.zh } : { ...TEXT.en, ...TEXT.app.en }
  const r = collectApp(opts, cwd0)
  const v = concludeApp(r)
  const verdictText = v.level === 'no-exit'
    ? t.verdictNoExit(v.blockers)
    : v.level === 'check-first'
      ? t.verdictCheck(r.glance.length)
      : t.verdictSafeExit

  const payload = {
    scope: 'app',
    verdict: v.level,
    verdictText,
    cwd: r.cwd,
    profile: r.app.profile,
    sessions: r.app.sessions,
    processes: r.app.processes.procs.map((p) => ({ name: p.name, pid: p.pid, memKB: p.memKB })),
    pendingRestart: r.app.restart.pending,
    lastRestart: r.app.restart.last,
    must: r.must.map((m) => ({ label: labelFor(m.id), text: m.text, next: m.next ?? null })),
    glance: r.glance.map((m) => ({ label: labelFor(m.id), text: m.text, next: m.next ?? null })),
    fine: r.fine.map((m) => ({ label: labelFor(m.id), text: m.text })),
    skipped: r.skipped.map((m) => ({ label: labelFor(m.id), text: m.text })),
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n')
  } else {
    process.stdout.write(render(r, t, v.level, verdictText, { color: process.stdout.isTTY === true }) + '\n')
  }

  if (opts.handoff || opts.report) {
    process.stdout.write('\n（app 自检不出交接件/报告：那是「关本会话」产出的东西）\n')
  }

  if (opts.strict && v.level !== 'safe-exit') process.exit(1)
  process.exit(0)
}

// 只在「被直接执行」时跑 main；被测试 import 时不跑（否则 --test 会把进程参数当 CLI 参数）。
//
// 判据不能用路径字符串相等：`npm link` 在全局目录建的是 **junction**，Node 会把
// `import.meta.url` 解析成真实路径，而 `process.argv[1]` 仍是 junction 路径 —— 两者不相等，
// main 就整个被跳过，于是「退出码 0 + 空输出」。那正是本工具最该避免的静默失败，实测踩过。
// 所以两边都先做 realpath 归一，再比。
function realOf(p) {
  try {
    return realpathSync.native(p)
  } catch {
    try {
      return realpathSync(p)
    } catch {
      return resolve(p)
    }
  }
}
const invokedDirectly = process.argv[1] !== undefined && realOf(process.argv[1]) === realOf(fileURLToPath(import.meta.url))
if (invokedDirectly) main(process.argv.slice(2))
