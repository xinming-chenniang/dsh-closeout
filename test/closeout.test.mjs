/**
 * dsh-closeout 的冒烟测试（无需浏览器 / 无需联网 / 无第三方依赖）。
 *
 * 重点钉三类最容易写错、且错了看不出来的东西：
 *   1. **读数的边界**（calls / span / maxTotalTokens）—— 只印数，不判「该不该交接」；
 *   2. **「最新 N 个」不是「遍历序前 N 个」** —— v0.1 的真 bug，见 listRecentFiles；
 *   3. **输出模型**：结论先行、三档结论、交接件骨架里有 `原会话：`（机器靠它对账）。
 *
 * 会话元数据的解析与 zstd 解耦（`parseSessionLines`），所以 Node 18/20 也能跑完这些用例。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync, symlinkSync, rmdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { parseArgs } from '../bin/closeout.mjs'
import { parsePorcelain } from '../lib/git.mjs'
import { countRecentFiles, listRecentFiles } from '../lib/files.mjs'
import { collectCallRefs, parseSessionLines, daysSpan, readHandoffs } from '../lib/session.mjs'
import { collect, conclude, sameTree, localGates, touchedBySession } from '../lib/checks.mjs'
import { checkProfile, collectApp, concludeApp, parseMem, readPatchNames, readPendingRestart, readRestartResult, scanSessions } from '../lib/app.mjs'
import { render, renderLadder, TEXT } from '../lib/render.mjs'
import { buildActions, verdictOf } from '../lib/matrix.mjs'
import { buildPhases, collectRecap, isRealUserMessage } from '../lib/recap.mjs'
import { labelFor, withLabel } from '../lib/labels.mjs'
import { activeSchedules, extractRecords, sessionBoundSchedules } from '../lib/schedules.mjs'
import { buildHandoff, writeHandoff, stampOf, safeName } from '../lib/handoff.mjs'
import { redact, redactSecrets, redactPaths } from '../lib/redact.mjs'
import { buildReport, findSyncScript } from '../lib/report.mjs'
import { decideShape, findWorkspaceRoot, resolveArtifactOut, resolveLedgerDir, writeLedgerStamp } from '../lib/workspace.mjs'

const HOUR = 3600e3

/** 测试期间的假 home：`resolveLedgerDir` 的全局兜底读 `os.homedir()`。 */
let testHome = undefined

/** 恢复环境变量：值为 undefined 时必须 delete，赋值会变成字符串 "undefined"。 */
function setEnv(key, value) {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

/**
 * 临时目录 + 保证清理。
 *
 * 同时把 HOME / USERPROFILE 指向测试自己的临时 home：`resolveLedgerDir` 在
 * 工作区没有本地 `handoffs/` 时会兜底到 `~/.dsh/handoffs/<工作区名>/`，不隔离
 * 就会把假工作区目录（%TEMP%\closeout-xxxx\one\workspace）写进**真实**的用户台账
 * —— 2026-11-09 据此清出 16 个残留目录。
 */
function withTmp(fn) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'closeout-'))
    testHome = mkdtempSync(join(tmpdir(), 'closeout-home-'))
    const prev = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
    setEnv('USERPROFILE', testHome)
    setEnv('HOME', testHome)
    try {
      await fn(dir)
    } finally {
      setEnv('USERPROFILE', prev.USERPROFILE)
      setEnv('HOME', prev.HOME)
      rmSync(dir, { recursive: true, force: true })
      rmSync(testHome, { recursive: true, force: true })
      testHome = undefined
    }
  }
}

/** 造一条会话事件行。 */
const ev = (type, time, data) => JSON.stringify({ type, time, data })

/* ------------------------------------------------------------------ git */

test('parsePorcelain：暂存 / 修改 / 未跟踪 分开数', () => {
  const r = parsePorcelain(['M  a.txt', ' M b.txt', '?? c.txt', 'MM d.txt', 'R  old -> new'].join('\n'))
  assert.equal(r.staged, 3) // M, MM, R
  assert.equal(r.modified, 2) // ' M' 一处 + 'MM' 的工作区那一半
  assert.equal(r.untracked, 1)
  assert.equal(r.files.length, 5)
})

test('parsePorcelain：空输入不炸', () => {
  assert.deepEqual(parsePorcelain(''), { staged: 0, modified: 0, untracked: 0, files: [], paths: [] })
  assert.deepEqual(parsePorcelain(undefined), { staged: 0, modified: 0, untracked: 0, files: [], paths: [] })
})

test('parsePorcelain：files 只留 20 个（展示用），paths 是全量（归属判定用）', () => {
  const text = Array.from({ length: 30 }, (_, i) => `?? f${String(i).padStart(2, '0')}.txt`).join('\n')
  const r = parsePorcelain(text)
  assert.equal(r.files.length, 20)
  assert.equal(r.paths.length, 30, '全量路径不能截到 20 —— 本会话改的文件可能排在第 21 个')
})

/* ---------------------------------------------------------------- files */

test('listRecentFiles：只收「够新」的，且跳过 node_modules', withTmp(async (dir) => {
  const fresh = join(dir, 'fresh.txt')
  const old = join(dir, 'old.txt')
  writeFileSync(fresh, 'x')
  writeFileSync(old, 'y')
  const longAgo = new Date(Date.now() - 48 * HOUR)
  utimesSync(old, longAgo, longAgo)
  const hits = listRecentFiles(dir, Date.now() - 12 * HOUR)
  assert.deepEqual(hits.map((h) => h.path.split(/[\\/]/).pop()), ['fresh.txt'])

  const nm = join(dir, 'node_modules')
  mkdirSync(nm)
  writeFileSync(join(nm, 'dep.js'), 'z')
  assert.equal(listRecentFiles(dir, 0).filter((h) => h.path.includes('node_modules')).length, 0)
}))

test('listRecentFiles：返回**最新**的 N 个，而不是目录遍历序的前 N 个', withTmp(async (dir) => {
  // 造 20 个文件：名字按 a00…a19，mtime 依次变新
  const now = Date.now()
  for (let i = 0; i < 20; i++) {
    const p = join(dir, `a${String(i).padStart(2, '0')}.txt`)
    writeFileSync(p, String(i))
    const t = new Date(now - (19 - i) * 60e3)
    utimesSync(p, t, t)
  }
  const hits = listRecentFiles(dir, 0, 3)
  assert.deepEqual(hits.map((h) => h.path.split(/[\\/]/).pop()), ['a19.txt', 'a18.txt', 'a17.txt'])
}))

test('countRecentFiles：数的是**总数**，不被「明细只列最新 N 个」截断', withTmp(async (dir) => {
  // 这条钉的是 2026-10-25 的假精确：`listRecentFiles(dir, since)` 默认只回 12 个，
  // 拿它的 length 当计数会把 20 个说成 12 个 —— 用户会照这个数决定要不要处理。
  for (let i = 0; i < 20; i++) writeFileSync(join(dir, `f${String(i).padStart(2, '0')}.txt`), String(i))
  assert.equal(listRecentFiles(dir, 0).length, 12, '明细默认还是只列 12 个')
  assert.equal(countRecentFiles(dir, 0), 20, '计数必须是真实总数')
}))

/* ------------------------------------------------------------ 会话元数据 */

test('parseSessionLines：调用数 / 跨天 / 结束原因 / 子会话标记', () => {
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id: 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', createdAt: 1000, cwd: 'D:\\x', delegationDepth: 0 }),
    ev('tool/call', 1000),
    ev('tool/call', 2000),
    ev('turn/start', 3000),
    ev('turn/end', 4000, { reason: { kind: 'error' } }),
  ]
  const m = parseSessionLines(lines)
  assert.equal(m.id, 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
  assert.equal(m.calls, 2)
  assert.equal(m.turns, 1)
  assert.equal(m.lastReason, 'error', 'turn/end 的 data.reason.kind 要能被读到')
  assert.equal(m.depth, 0)
})

test('parseSessionLines：segStart 取「最早一条 turn/start」，多轮会话覆盖全部轮次', () => {
  // 2026-10-26 实测：5 轮的会话只有 2 条 end-seed（会话中断时才写），
  // 取「最后 seed 之后」会把前面几轮漏掉 —— 那一轮里本会话写的文件就不报了。
  const T0 = 1_000_000_000_000
  const lines = [
    JSON.stringify({ type: 'session', id: 'session-bbbbbbbb-cccc-dddd-eeee-ffffffffffff', createdAt: T0, cwd: 'D:\\x', delegationDepth: 0 }),
    ev('user/message', T0 + 96 * HOUR), // 4 天后：第一轮
    ev('turn/start', T0 + 96 * HOUR),
    ev('tool/call', T0 + 96 * HOUR + 60e3),
    ev('turn/end', T0 + 96 * HOUR + 120e3, { reason: { kind: 'completed' } }),
    ev('session/end-seed', T0 + 97 * HOUR), // 会话中断
    ev('user/message', T0 + 101 * HOUR), // 第二轮
    ev('turn/start', T0 + 101 * HOUR),
    ev('tool/call', T0 + 101 * HOUR + 60e3),
  ]
  const m = parseSessionLines(lines)
  assert.equal(m.first, T0, 'first 仍是创建时间（有别的用途，别动它）')
  assert.equal(m.lastSeed, T0 + 97 * HOUR)
  assert.equal(m.segStart, T0 + 96 * HOUR, '本会话起点 = 最早一轮的开始，不是最后一段')
})

test('parseSessionLines：没有 turn/start 时 segStart 退回 lastSeed → first', () => {
  const T0 = 1_700_000_000_000
  // 只有 end-seed 的会话（被中断、还没开始新一轮）
  const seeded = [
    JSON.stringify({ type: 'session', id: 'session-cccccccc-dddd-eeee-ffff-000000000000', createdAt: T0 }),
    ev('session/end-seed', T0 + 5e3),
  ]
  assert.equal(parseSessionLines(seeded).segStart, T0 + 5e3)
  // 什么都没有时退回 first
  const bare = [JSON.stringify({ type: 'session', id: 'session-cccccccc-dddd-eeee-ffff-000000000000', createdAt: T0 })]
  assert.equal(parseSessionLines(bare).segStart, T0)
})

test('parseArgs：--hours 显式给过才强制固定窗口（hoursExplicit）', () => {
  assert.equal(parseArgs([]).hoursExplicit, false, '默认 = 用本段会话起点，不管小时数')
  assert.equal(parseArgs(['--hours', '3']).hoursExplicit, true)
  assert.equal(parseArgs(['--hours', '3']).hours, 3)
})

test('touchedBySession：只按时间判归属，判不出来时宁可当「是」', withTmp(async (dir) => {
  const anchor = Date.now() - 60e3
  const oldFile = join(dir, 'old.txt')
  writeFileSync(oldFile, 'x')
  const old = new Date(anchor - 2 * HOUR)
  utimesSync(oldFile, old, old)
  // 1) 文件都早于锚点、也没有本段的未推提交 → 不是这次会话改的
  assert.equal(touchedBySession({ dir, paths: ['old.txt'], unpushedTimes: [] }, anchor), false)
  // 2) 有一个文件 mtime 在锚点之后 → 是
  writeFileSync(join(dir, 'fresh.txt'), 'y')
  assert.equal(touchedBySession({ dir, paths: ['old.txt', 'fresh.txt'], unpushedTimes: [] }, anchor), true)
  // 3) 未推提交的提交时间在锚点之后 → 是
  assert.equal(touchedBySession({ dir, paths: ['old.txt'], unpushedTimes: [anchor + 1e3] }, anchor), true)
  // 4) 改名行判不出来 → 当「是」（漏报比多报糟）
  assert.equal(touchedBySession({ dir, paths: ['a.txt -> b.txt'], unpushedTimes: [] }, anchor), true)
}))

test('daysSpan：同一天记 1，跨天按自然日向上取整', () => {
  assert.equal(daysSpan(0, 1000), 1)
  assert.equal(daysSpan(0, 30 * HOUR), 2)
})

test('readHandoffs：只认 `原会话：` 行，跳过「非单会话收口」', withTmp(async (dir) => {
  const id = 'session-11111111-2222-3333-4444-555555555555'
  writeFileSync(join(dir, 'a.md'), `# 交接\n\n> 原会话：${id}\n\n正文里提到别的 id 不算。\n`)
  writeFileSync(join(dir, 'b.md'), `# 索引件\n\n非单会话收口\n\n正文顺带提 ${id}\n`)
  writeFileSync(join(dir, 'c.md'), `# 随手记\n\n正文提一下 ${id}\n`, 'utf8')
  const ledger = readHandoffs(dir)
  assert.equal(ledger.ids.has(id), true, 'a.md 应当认领这个会话')
  assert.equal(ledger.files.length, 2, 'b.md 被跳过、c.md 没有原会话行但也不叠加 id')
  assert.equal(ledger.files.find((f) => f.name === 'c.md').ids.length, 0, '正文里顺带提到的 id 不算')
}))

test('readHandoffs：给出台账格式字段（文件名状态段 + 件首三行块）', withTmp(async (dir) => {
  const id = 'session-22222222-3333-4444-5555-666666666666'
  writeFileSync(join(dir, '（进行中）20261109-好件.md'), `# 好件\n\n> 状态：进行中\n> 更新：2026-11-09 23:00\n> 完成判据：x\n\n> 原会话：${id}\n`)
  writeFileSync(join(dir, '20261109-手写件.md'), `# 手写件\n\n> 原会话：${id} · 状态：**已收口**\n`)
  const ledger = readHandoffs(dir)
  const good = ledger.files.find((f) => f.name.startsWith('（进行中）'))
  const bad = ledger.files.find((f) => f.name === '20261109-手写件.md')
  assert.equal(good.statusName, '进行中')
  assert.deepEqual([good.hasStatusLine, good.hasUpdated, good.hasCriteria], [true, true, true])
  assert.equal(bad.statusName, null, '文件名没状态段 → statusName 为空')
  assert.equal(bad.hasStatusLine, false, '行内 `· 状态：` 不算状态块')
}))

/* ------------------------------------------------------------ 工作区契约 v0.7 */

test('findWorkspaceRoot：台账优先；没有台账时退回最近的 AGENTS.md / .git', withTmp(async (dir) => {
  const ws = join(dir, 'ws')
  const sub = join(ws, 'tmp', '20261028-task')
  mkdirSync(sub, { recursive: true })
  writeFileSync(join(ws, 'AGENTS.md'), '# ws')

  const noLedger = findWorkspaceRoot(sub)
  assert.equal(noLedger.root, ws, '在 tmp 子目录里跑收尾，工作区根要回到有 AGENTS.md 的那层')
  assert.equal(noLedger.ledger, null)
  assert.equal(decideShape(noLedger), 'report', '没有台账 → 形态是报告')

  mkdirSync(join(ws, 'handoffs'))
  const withLedger = findWorkspaceRoot(sub)
  assert.equal(withLedger.root, ws)
  assert.equal(withLedger.ledger, join(ws, 'handoffs'))
  assert.equal(decideShape(withLedger), 'handoff', '有台账 → 形态是交接件')
}))

test('findWorkspaceRoot：往上没有任何标记时退回 cwd（外部用户随便一个目录）', withTmp(async (dir) => {
  const r = findWorkspaceRoot(dir)
  assert.equal(r.root, resolve(dir))
  assert.equal(decideShape(r), 'report')
}))

test('resolveLedgerDir：显式 --handoffs > 工作区 handoffs/ > 全局工作区分目录', withTmp(async (dir) => {
  const ws = join(dir, 'proj')
  mkdirSync(ws, { recursive: true })

  assert.equal(
    resolveLedgerDir({ workspaceRoot: ws, cwd: ws, explicit: './ledger' }),
    resolve(ws, 'ledger'),
    '显式路径按 cwd 解析（调用者的原意），并优先于探测',
  )

  const globalOne = resolveLedgerDir({ workspaceRoot: ws, cwd: ws })
  assert.equal(globalOne.split(/[\\/]/).pop(), 'proj', '没有本地台账时按工作区名分子目录')
  assert.ok(!globalOne.endsWith(join('.dsh', 'handoffs')), '不能倒进全局台账根 —— 多工作区会混在一起')
  assert.ok(
    testHome !== undefined && resolve(globalOne).startsWith(resolve(testHome)),
    `全局兜底必须落在测试自己的临时 home 里 —— 不能污染真实的 ~/.dsh/handoffs（实际落到 ${globalOne}）`,
  )

  mkdirSync(join(ws, 'handoffs'))
  assert.equal(resolveLedgerDir({ workspaceRoot: ws, cwd: ws }), join(ws, 'handoffs'), '有本地台账就用它')
}))

test('writeLedgerStamp / resolveLedgerDir：同名工作区靠归属戳区分，不混目录', withTmp(async (dir) => {
  const a = join(dir, 'one', 'workspace')
  const b = join(dir, 'two', 'workspace')
  mkdirSync(a, { recursive: true })
  mkdirSync(b, { recursive: true })
  const da = resolveLedgerDir({ workspaceRoot: a, cwd: a })
  writeLedgerStamp(da, a)
  assert.equal(resolveLedgerDir({ workspaceRoot: a, cwd: a }), da, '同一个工作区要稳定落回同一目录')
  const db = resolveLedgerDir({ workspaceRoot: b, cwd: b })
  assert.notEqual(db, da, '同名但不同路径的工作区必须分开')
  assert.ok(
    testHome !== undefined && resolve(da).startsWith(resolve(testHome)),
    `台账戳必须写进临时 home（实际 ${da}）—— 写到真实 ~/.dsh/handoffs 就是污染，测试结束还得人手动清`,
  )
}))

test('resolveArtifactOut：相对路径按工作区根解析，不是 cwd', withTmp(async (dir) => {
  const ws = join(dir, 'ws')
  const sub = join(ws, 'tmp', 'task')
  mkdirSync(sub, { recursive: true })
  // v0.6 的 bug：在 tmp\<任务>\ 里跑收尾，报告落到那个一次性目录里
  assert.equal(resolveArtifactOut('docs/r.md', { workspaceRoot: ws }), resolve(ws, 'docs', 'r.md'))
  assert.equal(resolveArtifactOut(resolve(dir, 'abs.md'), { workspaceRoot: ws }), resolve(dir, 'abs.md'), '绝对路径原样')
}))

test('collect：返回 workspace 与形态（有 handoffs/ 的工作区判 handoff）', withTmp(async (dir) => {
  const ws = join(dir, 'proj')
  const sub = join(ws, 'sub')
  mkdirSync(sub, { recursive: true })
  mkdirSync(join(ws, 'handoffs'))
  const opts = parseArgs(['--sessions-dir', join(dir, 'nope'), '--repo', sub])
  const r = collect(opts, sub)
  assert.equal(r.workspace.root, ws)
  assert.equal(r.workspace.shape, 'handoff')
  assert.equal(r.handoff.dir, join(ws, 'handoffs'), '台账目录必须跟着工作区走')
}))

/* -------------------------------------------------------------- 采集与结论 */

test('collect：空环境（无仓库 / 无临时目录 / 无会话）不该报必须处理', withTmp(async (dir) => {
  const opts = parseArgs(['--sessions-dir', join(dir, 'nope'), '--handoffs', join(dir, 'none')])
  const r = collect(opts, dir)
  assert.deepEqual(r.repos, [])
  assert.deepEqual(r.temp, [])
  assert.equal(r.must.length, 0)
  assert.ok(r.skipped.length >= 1, '读不到会话必须落在 skipped，而不是静默当成没问题')
  // 2026-12-01：宿主内存态（后台 jobs / 终端 / 挂起的审批）外部读不到，必须明说没查
  assert.ok(r.skipped.some((s) => s.id === 'host-memory'), `缺 host-memory skipped：${JSON.stringify(r.skipped)}`)
}))

test('sameTree：子目录算同一棵树，同名前缀的兄弟目录不算', () => {
  assert.equal(sameTree('D:\\dsh', 'D:\\dsh\\sub'), true, '在子目录里跑是正常用法')
  assert.equal(sameTree('D:\\dsh\\sub', 'D:\\dsh'), true)
  assert.equal(sameTree('D:\\dsh', 'D:\\dsh2'), false, 'dsh2 不是 dsh 的子目录')
  assert.equal(sameTree('/a/b', '/a/b/c'), true)
  assert.equal(sameTree('/a/b', '/a/c'), false)
})

test('render：会话的 cwd 与当前目录不同树时，必须出现提示', () => {
  const r = {
    cwd: 'D:/other/place', hours: 12, repos: [], temp: [],
    session: {}, sessionInfo: { id: 'session-x', calls: 1, span: 1 },
    handoff: { exists: false, note: '台账没有本会话交接件', cwdMismatch: 'D:\\dsh' },
    must: [], glance: [], fine: [], skipped: [],
  }
  assert.match(render(r, TEXT.zh, 'safe-all', TEXT.zh.verdictSafeAll), /记录的目录是 D:\\dsh/)
})

test('conclude：三段门槛逐级累加（结束 → 归档 → 删除）', () => {
  assert.equal(conclude({ must: [{ text: 'x', kind: 'stay' }] }).level, 'stay-open')
  assert.equal(conclude({ must: [{ text: 'x', kind: 'archive' }] }).level, 'no-archive')
  assert.equal(conclude({ must: [{ text: 'x', kind: 'disk' }] }).level, 'no-delete')
  assert.equal(conclude({ must: [{ text: 'x' }] }).level, 'no-delete', '没标 kind 的按 disk 算')
  // 更早那段有 blocker 时，后面两段一并挡住
  const mixed = conclude({ must: [{ kind: 'disk' }, { kind: 'stay' }, { kind: 'archive' }] })
  assert.equal(mixed.level, 'stay-open')
  assert.deepEqual(mixed.kinds, { stay: 1, archive: 1, disk: 1 })
  assert.equal(mixed.blockers, 3)
  assert.equal(conclude({ must: [] }).level, 'safe-all', 'safe 已改名 safe-all（2026-12-04 用户定）')
})

/* ---------------------------------------- 五步阶梯（2026-12-04） */

test('buildActions：五步阶梯，轴内累加、轴间互不串味', () => {
  const sess = {
    must: [{ id: 'temp-files', kind: 'disk' }],
    glance: [{ id: 'repo-behind', kind: 'disk' }],
  }
  const app = { must: [{ id: 'app-profile-broken', kind: 'exit' }], glance: [] }
  const by = Object.fromEntries(buildActions(sess, app).map((a) => [a.action, a]))

  assert.deepEqual(Object.keys(by), ['stop', 'archive', 'delete', 'exit', 'restart'], '五行顺序固定')
  // 会话轴的 disk 只挡删除 —— 不该顺带挡住关闭/重启（应用轴是另一根轴）
  assert.equal(by.stop.state, 'ok')
  assert.equal(by.delete.state, 'blocked')
  assert.equal(by.exit.state, 'blocked', 'profile 坏了 → 关了回不来')
  assert.equal(by.restart.state, 'blocked')
  // 应用轴的 exit 不该反过来挡住删除
  assert.equal(by.delete.blockers.length, 1)
  assert.equal(by.delete.blockers[0].id, 'temp-files')
})

test('buildActions：stay 挡住前三步，check 只让那一行变「!」', () => {
  const sess = {
    must: [{ id: 'schedule-session-bound', kind: 'stay' }],
    glance: [{ id: 'handoff-block', kind: 'archive' }],
  }
  const by = Object.fromEntries(buildActions(sess, null).map((a) => [a.action, a]))
  for (const a of ['stop', 'archive', 'delete']) assert.equal(by[a].state, 'blocked', a)
  assert.equal(by.exit.state, 'ok', '没给应用轴数据时，关闭/重启按「没查」处理')
  assert.equal(by.restart.state, 'ok')

  const soft = Object.fromEntries(buildActions({ must: [], glance: [{ id: 'handoff-block', kind: 'archive' }] }, null).map((a) => [a.action, a]))
  assert.equal(soft.archive.state, 'check')
  assert.equal(soft.stop.state, 'ok')
  assert.equal(verdictOf(buildActions({ must: [], glance: [{ id: 'handoff-block', kind: 'archive' }] }, null)), 'safe-all', 'check 不改结论')
})

test('verdictOf：报最前面被挡住的那一步', () => {
  const mk = (kinds) => kinds.map((kind, i) => ({ id: `x${i}`, kind, text: kind }))
  assert.equal(verdictOf(buildActions({ must: mk(['stay']) }, null)), 'stay-open')
  assert.equal(verdictOf(buildActions({ must: mk(['archive']) }, null)), 'no-archive')
  assert.equal(verdictOf(buildActions({ must: mk(['disk']) }, null)), 'no-delete')
  assert.equal(verdictOf(buildActions({ must: mk(['disk']) }, { must: mk(['exit']) })), 'no-delete', '会话轴更靠前')
  assert.equal(verdictOf(buildActions(null, { must: mk(['exit']) })), 'no-exit')
  assert.equal(verdictOf(buildActions(null, { must: mk(['restart']) })), 'no-restart')
  assert.equal(verdictOf(buildActions(null, null)), 'safe-all')
})

test('renderLadder：连续被挡的行写「同上」，全通时不铺五行', () => {
  const t = TEXT.zh
  const blocked = buildActions({ must: [{ id: 'schedule-session-bound', kind: 'stay', text: '定时任务绑在本会话上' }] }, null)
  const out = renderLadder(blocked, t).join('\n')
  assert.match(out, /能到哪一步/)
  assert.match(out, /✗ 结束会话/)
  assert.match(out, /同上/, '后两行不该把同一句话再印两遍')
  assert.match(out, /✓ 关闭 DSH/)

  const clean = buildActions({ must: [], glance: [] }, { must: [], glance: [] })
  assert.deepEqual(renderLadder(clean, t), [], '全通时压成一句结论，不铺五行 ✓')
})

test('render：传 actions 才出现阶梯；不传时输出与旧版一致', () => {
  const r = {
    cwd: 'D:/x', hours: 12, repos: [], temp: [],
    session: {}, sessionInfo: {}, handoff: { exists: false, note: '台账没有本会话交接件' },
    must: [], glance: [], fine: [], skipped: [],
  }
  const plain = render(r, TEXT.zh, 'safe-all', TEXT.zh.verdictSafeAll)
  assert.doesNotMatch(plain, /能到哪一步/)
  const withLadder = render(r, TEXT.zh, 'no-delete', TEXT.zh.verdictNoDelete(1), {
    actions: buildActions({ must: [{ id: 'temp-files', kind: 'disk', text: 'tmp 里写了 3 个文件' }], glance: [] }, null),
  })
  assert.match(withLadder, /能到哪一步/)
  assert.match(withLadder, /✗ 删除/)
})

test('render：结论句在最前；读数行只报数、不带判定', () => {
  const r = {
    cwd: 'D:/x', hours: 12, repos: [], temp: [],
    session: {}, sessionInfo: {}, handoff: { exists: false, note: '台账没有本会话交接件' },
    must: [{ id: 'repo-dirty', text: 'repo 脏' }], glance: [], fine: [], skipped: [],
  }
  const out = render(r, TEXT.zh, 'no-delete', TEXT.zh.verdictNoDelete(1))
  const lines = out.split('\n')
  assert.ok(lines.findIndex((l) => l.startsWith('结论')) < lines.findIndex((l) => l.startsWith('必须处理')), '结论必须先出现')
  assert.match(out, /先别删/)

  const safe = render({ ...r, must: [] }, TEXT.zh, 'safe-all', TEXT.zh.verdictSafeAll)
  assert.match(safe, /可以结束、归档、删除/)
  assert.match(safe, /会话读数/)
  assert.doesNotMatch(safe, /该不该交接|删之前先写交接件/, '收尾本身就是交接，输出里不该再出现这种判定')
})

/* ---------------------------------------------------------------- 交接件 */

test('buildHandoff：必须有 `原会话：` 一行（机器靠它对账）', () => {
  const id = 'session-99999999-8888-7777-6666-555555555555'
  const r = {
    cwd: 'D:/work/api', hours: 12,
    repos: [{ dir: 'D:/work/api', dirty: true, staged: 0, modified: 2, untracked: 1, ahead: 1, behind: 0, upstream: true, files: ['a.ts'] }],
    temp: [],
    session: { id, calls: 400 },
    sessionInfo: { id, calls: 400, span: 2, last: Date.now() },
    handoff: { exists: false, note: '台账没有本会话交接件' },
    must: [{ id: 'repo-dirty', text: 'D:/work/api → 2 已修改' }],
    glance: [], fine: [], skipped: [],
  }
  const text = buildHandoff(r, { now: 1792448000000, task: 'api 收尾' })
  assert.match(text, new RegExp(`原会话：${id}`))
  assert.match(text, /## 做了什么/)
  assert.match(text, /## 当前状态/)
  assert.match(text, /## 回滚点/)
  assert.match(text, /未提交 3/, '表格里要有可复跑的事实')
  assert.match(text, /> 会话：400 次调用/, '件首要有会话读数')
  assert.doesNotMatch(text, /交接判据|超线/, '不再写交接判据行')
})

test('buildHandoff：件首必须有三行状态块（契约 ③；2026-11-09 补）', () => {
  const id = 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const r = {
    cwd: 'D:/work/api', hours: 12, repos: [], temp: [],
    session: { id, calls: 400 },
    sessionInfo: { id, calls: 400, span: 2, last: Date.now() },
    handoff: { exists: false, note: null },
    must: [], glance: [], fine: [], skipped: [],
  }
  const text = buildHandoff(r, { now: 1792448000000, task: '三行块' })
  assert.match(text, /^> 状态：进行中$/m)
  assert.match(text, /^> 更新：\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/m)
  assert.match(text, /^> 完成判据：/m)
  assert.match(text, /^> 原会话：session-/m)
  assert.doesNotMatch(text, /· 状态：进行中/, '生成的文件不能只有行内状态')
})

test('writeHandoff：默认不覆盖已有文件', withTmp(async (dir) => {
  const now = 1792448000000
  const name = `（进行中）${stampOf(now)}-${safeName('任务')}.md`
  writeFileSync(join(dir, name), 'old')
  const w = writeHandoff(dir, 'new', { task: '任务', now })
  assert.equal(w.written, false)
  assert.equal(w.reason, 'exists')

  const w2 = writeHandoff(dir, 'new', { task: '任务', now, force: true })
  assert.equal(w2.written, true)
}))

test('safeName：挡掉路径分隔符与非法字符', () => {
  assert.equal(safeName('a/b\\c:d*?"<>|e'), 'a-b-c-d-e')
  assert.equal(safeName('   '), 'session')
})

/* ---------------------------------------------------------------- CLI */

test('parseArgs：未知参数 / 非法数值 / 缺值 都报错', () => {
  assert.throws(() => parseArgs(['--nope']), /unknown argument/)
  assert.throws(() => parseArgs(['--hours', '0']), /positive/)
  assert.throws(() => parseArgs(['--threshold', '5']), /unknown argument/, '交接阈值参数已随判据一起退役')
  assert.throws(() => parseArgs(['--repo']), /missing value/)
  assert.deepEqual(parseArgs(['--repo', 'a', '--repo', 'b', '--zh']).repos, ['a', 'b'])
  const o = parseArgs(['--handoff', '--task', 'x', '--dry-run', '--session', 'last'])
  assert.equal(o.handoff, true)
  assert.equal(o.task, 'x')
  assert.equal(o.dryRun, true)
  assert.equal(o.session, 'last')
})

test('CLI 直接跑：退出码 0，--json 是合法 JSON 且含结论字段', () => {
  const here = fileURLToPath(new URL('..', import.meta.url))
  const out = execFileSync(process.execPath, ['bin/closeout.mjs', '--json'], { cwd: here, encoding: 'utf8' })
  const j = JSON.parse(out)
  assert.ok(Array.isArray(j.repos))
  assert.ok(['stay-open', 'no-archive', 'no-delete', 'safe-all'].includes(j.verdict), `verdict 取值意外：${j.verdict}`)
  assert.equal(typeof j.verdictText, 'string')
  assert.equal(typeof j.blockers, 'number')
  assert.deepEqual(Object.keys(j.blockersByKind).sort(), ['archive', 'disk', 'stay'])
  assert.ok(Array.isArray(j.must) && Array.isArray(j.skipped))
})

test('CLI --explain：自述给出判定顺序与覆盖开关，且不依赖会话', () => {
  const here = fileURLToPath(new URL('..', import.meta.url))
  const out = execFileSync(process.execPath, ['bin/closeout.mjs', '--explain', '--zh'], { cwd: here, encoding: 'utf8' })
  assert.match(out, /判定顺序/)
  assert.match(out, /会话读数|只是\*\*读数\*\*/)
  assert.match(out, /不读对话正文/)
  assert.match(out, /shared-handoff-dsh/)
  assert.doesNotMatch(out, /--threshold|该不该写交接件）/)

  assert.ok(!/SyntaxError/.test(out), '--explain 输出不该包含语法错误')
})

test('CLI 通过 junction / symlink 调用也能跑（invokedDirectly 不能用路径字符串比较）', () => {
  const here = fileURLToPath(new URL('..', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'closeout-junction-'))
  const link = join(dir, 'pkg')
  try {
    symlinkSync(here, link, 'junction')
    let out = ''
    try {
      out = execFileSync(process.execPath, [join(link, 'bin', 'closeout.mjs'), '--json'], { encoding: 'utf8' })
    } catch (e) {
      out = e && e.stdout ? String(e.stdout) : ''
    }
    assert.ok(out.trim().startsWith('{'), '通过 junction 调用必须有输出；空输出 + 退出码 0 就是那个静默失败')
    JSON.parse(out)
  } finally {
    // junction 只删链接本身：先 rmdir 链接，再删临时目录，最后确认源目录还在
    if (existsSync(link)) {
      try {
        rmdirSync(link)
      } catch {
        // 试探式清理：不阻断测试，但下面会断言源目录仍在
      }
    }
    rmSync(dir, { recursive: true, force: true })
    assert.equal(existsSync(join(here, 'bin', 'closeout.mjs')), true, '清理 junction 时不能误删源目录')
  }
})

test('CLI --strict：有必须处理项时退出码 1', () => {
  const here = fileURLToPath(new URL('..', import.meta.url))
  // 在一个「自身未提交」的仓库里跑：仓库干净与否取决于工作区，这里改用必然命中的临时目录
  const dir = mkdtempSync(join(tmpdir(), 'closeout-strict-'))
  try {
    writeFileSync(join(dir, 'fresh.ts'), 'x')
    let code = 0
    try {
      execFileSync(process.execPath, [join(here, 'bin', 'closeout.mjs'), '--strict', '--temp', dir, '--hours', '1'], { cwd: dir, encoding: 'utf8' })
    } catch (e) {
      code = e.status
    }
    assert.equal(code, 1, '有必须处理项时 --strict 应当 exit 1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/* --------------------------------------------------------------- report */

test('buildReport：四段齐全，且不写「原会话：」行', withTmp(async (dir) => {
  const r = {
    cwd: dir,
    repos: [{ dir, branch: 'main', staged: 0, modified: 0, untracked: 0, dirty: false, ahead: 0, behind: 0, upstream: true, files: [] }],
    temp: [{ dir: join(dir, 'tmp'), files: [] }],
    hours: 12,
    sessionInfo: { id: 'session-abc', calls: 12, span: 1, last: Date.now() },
    must: [],
    glance: [],
    fine: [],
    skipped: [],
    session: null,
    handoff: { exists: false, dir: join(dir, 'handoffs') },
  }
  const text = buildReport(r, { level: 'safe-all', blockers: 0 })
  for (const h of ['## 结论', '## 做了什么', '## 当前状态', '## 未决 / 下一步', '## 回滚点']) {
    assert.ok(text.includes(h), `缺少 ${h}`)
  }
  assert.ok(!text.includes('原会话：'), '报告不能带原会话行，否则会被 handoffs 台账当成交接件')
  // v0.7 起产物脱敏：`C:/Users/<name>` 会被打码，所以只断言路径末段还在
  assert.ok(text.includes(dir.split(/[\\/]/).pop()), '报告要提到工作目录（用户名段会被打码）')
}))

test('findSyncScript：只探测 tools/dsh-sync.*，不调用', withTmp(async (dir) => {
  assert.equal(findSyncScript(dir), null)
  mkdirSync(join(dir, 'tools'), { recursive: true })
  writeFileSync(join(dir, 'tools', 'dsh-sync.ps1'), '# stub')
  const hit = findSyncScript(dir)
  assert.ok(hit && hit.name === 'dsh-sync.ps1')
}))

test('parseArgs：--cwd / --report / --report-out', () => {
  const o = parseArgs(['--cwd', 'D:/w', '--report', '--report-out', 'r.md'])
  assert.equal(o.cwd, 'D:/w')
  assert.equal(o.report, true)
  assert.equal(o.reportOut, 'r.md')
})

test('parseArgs：handoff / report 子命令已删除，要报错并指向开关（不静默忽略）', () => {
  // 0.9.4：产物照旧能产，入口只剩 session / app。旧写法必须炸出来 ——
  // 静默忽略会让脚本一直以为自己还在产交接件。
  assert.throws(() => parseArgs(['handoff', '--task', 't']), /removed in 0\.9\.4.*--handoff/)
  assert.throws(() => parseArgs(['report']), /removed in 0\.9\.4.*--report/)
  assert.throws(() => parseArgs(['--zh', 'handoff']), /removed in 0\.9\.4/)
  // 开关照旧
  assert.equal(parseArgs(['--handoff', '--task', 't']).handoff, true)
  assert.equal(parseArgs(['--report']).report, true)
  assert.equal(parseArgs(['app']).scope, 'app')
  assert.equal(parseArgs([]).scope, 'session', '不给子命令时默认就是 session')
})

/* --------------------------------------------------------- app 口径（关闭 DSH） */

test('parseArgs：子命令 app / session；默认仍是 session（向后兼容）', () => {
  assert.equal(parseArgs([]).scope, 'session')
  assert.equal(parseArgs(['session', '--json']).scope, 'session')
  assert.equal(parseArgs(['app', '--zh']).scope, 'app')
  assert.equal(parseArgs(['app', '--recent-minutes', '5']).recentMinutes, 5)
  assert.equal(parseArgs(['app']).appName, 'DeepSeek Harness')
  assert.throws(() => parseArgs(['app', '--max-sessions', '0']), /positive/)
})

test('parseMem：tasklist 的内存列（带千分位 / 单位）', () => {
  assert.equal(parseMem('123,456 K'), 123456)
  assert.equal(parseMem('1.5 G'), Math.round(1.5 * 1048576))
  assert.equal(parseMem('2 M'), 2048)
  assert.equal(parseMem(''), null)
  assert.equal(parseMem('n/a'), null)
})

test('checkProfile：坏 JSON / 空 bundles / link 目标不存在 = 必须处理（下次起不来）', withTmp(async (dir) => {
  const p = join(dir, 'profile')
  mkdirSync(p, { recursive: true })

  writeFileSync(join(p, 'package.json'), '{ not json')
  assert.equal(checkProfile(p).must.length, 1)

  writeFileSync(join(p, 'package.json'), JSON.stringify({ dependencies: {}, dsh: { profile: { bundles: [] } } }))
  assert.match(checkProfile(p).must[0].text, /bundles/)

  writeFileSync(join(p, 'package.json'), JSON.stringify({
    dependencies: { a: 'link:D:/no-such-dir' },
    dsh: { profile: { bundles: ['a'] } },
  }))
  const c = checkProfile(p)
  assert.ok(c.must.some((m) => /目标不存在/.test(m.text)), `应报 link 断开：${JSON.stringify(c.must)}`)
}))

test('checkProfile：第三方可解析即通过；@deepseek-ai 内置包不落 node_modules 也不误报', withTmp(async (dir) => {
  const p = join(dir, 'profile')
  mkdirSync(join(p, 'node_modules', 'ok'), { recursive: true })
  writeFileSync(join(p, 'node_modules', 'ok', 'package.json'), '{}')
  writeFileSync(join(p, 'package.json'), JSON.stringify({
    dependencies: { ok: '1.0.0' },
    dsh: { profile: { bundles: ['ok', '@deepseek-ai/dsh-base'] } },
  }))
  const c = checkProfile(p)
  assert.equal(c.must.length, 0, `内置包不该被要求出现在 dependencies：${JSON.stringify(c.must)}`)
  assert.ok(c.fine.some((f) => /全部可解析/.test(f.text)))
}))

test('scanSessions：60 次调用且末尾 interrupted 只作读数，不再进「顺手看一眼」（2026-12-04）', withTmp(async (dir) => {
  const zlib = await import('node:zlib')
  if (typeof zlib.zstdCompressSync !== 'function') return // Node < 22：会话这项本来整项降级
  const root = join(dir, 'sessions')
  const id = 'session-11111111-2222-3333-4444-555555555555'
  const sdir = join(root, '--x--', id)
  mkdirSync(sdir, { recursive: true })
  const now = Date.now()
  const lines = [JSON.stringify({ type: 'session', id, createdAt: now - 60000, cwd: dir, delegationDepth: 0 })]
  for (let i = 0; i < 60; i++) lines.push(JSON.stringify({ type: 'tool/call', time: now - 50000 + i * 10 }))
  lines.push(JSON.stringify({ type: 'turn/end', time: now - 40000, data: { reason: { kind: 'interrupted' } } }))
  writeFileSync(join(sdir, 'session.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(lines.join('\n'))))

  const r = scanSessions({ sessionsDir: root, recentMinutes: 15, maxSessions: 5, minCalls: 50 })
  assert.equal(r.stats.total, 1)
  assert.equal(r.stats.open, 1, '读数还要数出来')
  assert.equal(r.glance.filter((g) => g.id === 'app-sessions-open').length, 0, '它不算关门条件，不能回到 glance')
  assert.equal(r.must.length, 0)
}))

test('scanSessions：excludeId 只影响「最近在写」的读数，不再有那条判据（2026-12-04）', withTmp(async (dir) => {
  const zlib = await import('node:zlib')
  if (typeof zlib.zstdCompressSync !== 'function') return // Node < 22
  const root = join(dir, 'sessions')
  const mk = (id) => {
    const sdir = join(root, '--x--', id)
    mkdirSync(sdir, { recursive: true })
    const now = Date.now()
    const lines = [JSON.stringify({ type: 'session', id, createdAt: now - 60000, cwd: dir, delegationDepth: 0 })]
    for (let i = 0; i < 60; i++) lines.push(JSON.stringify({ type: 'tool/call', time: now - 50000 + i * 10 }))
    lines.push(JSON.stringify({ type: 'turn/end', time: now - 40000, data: { reason: { kind: 'interrupted' } } }))
    writeFileSync(join(sdir, 'session.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(lines.join('\n'))))
  }
  const self = 'session-11111111-2222-3333-4444-555555555555'
  const other = 'session-99999999-8888-7777-6666-555555555555'
  mk(self)
  mk(other)

  const all = scanSessions({ sessionsDir: root, recentMinutes: 15, maxSessions: 5, minCalls: 50 })
  assert.equal(all.stats.recent, 2)
  assert.equal(all.stats.open, 2)
  assert.equal(all.glance.filter((g) => g.id === 'app-sessions-open').length, 0, '未收口会话不是判据')

  const withoutSelf = scanSessions({ sessionsDir: root, recentMinutes: 15, maxSessions: 5, minCalls: 50, excludeId: self })
  assert.equal(withoutSelf.stats.recent, 1, '本会话不该被算进「最近在写」的读数')
  assert.equal(withoutSelf.stats.selfExcluded, 1)
  // 「最近 N 分钟有会话在写」已不是判据（2026-12-04 用户定：恒真、没区分力）——
  // 它只能作为 stats.recent 的读数存在，不许再产出 glance 项。
  assert.equal(all.glance.filter((g) => g.id === 'app-sessions-recent').length, 0, '这条判据必须消失')
  assert.equal(withoutSelf.glance.filter((g) => g.id === 'app-sessions-recent').length, 0)
}))

test('readPendingRestart：没标记 / 标记坏了 要分开', withTmp(async (dir) => {
  assert.equal(readPendingRestart(join(dir, 'none')).found, false)
  writeFileSync(join(dir, 'pending-restart.json'), '{ broken')
  const r = readPendingRestart(dir)
  assert.equal(r.found, true)
  assert.ok(r.error, '解析失败必须暴露出来，不能当成"没有标记"')
}))

test('concludeApp：三档结论', () => {
  assert.equal(concludeApp({ must: [{}], glance: [] }).level, 'no-exit')
  assert.equal(concludeApp({ must: [], glance: [{}] }).level, 'check-first')
  assert.equal(concludeApp({ must: [], glance: [] }).level, 'safe-exit')
})

test('CLI app：--json 是合法 JSON，scope=app，结论三档之一', () => {
  const here = fileURLToPath(new URL('..', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'closeout-app-'))
  try {
    const out = execFileSync(process.execPath, [
      join(here, 'bin', 'closeout.mjs'), 'app', '--json',
      '--sessions-dir', join(dir, 'no-sessions'),
      '--profile', join(dir, 'no-profile'),
      '--restart-dir', join(dir, 'no-restart'),
      '--app-name', '__no_such_app__',
    ], { cwd: dir, encoding: 'utf8' })
    const j = JSON.parse(out)
    assert.equal(j.scope, 'app')
    assert.ok(['no-exit', 'check-first', 'safe-exit'].includes(j.verdict), `verdict 取值意外：${j.verdict}`)
    assert.equal(typeof j.verdictText, 'string')
    assert.ok(Array.isArray(j.must) && Array.isArray(j.skipped))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('localGates：没有 tools/ 脚本时明说没查，而不是当成通过', withTmp(async (dir) => {
  const g = localGates(dir)
  assert.equal(g.fine.length, 0)
  assert.ok(g.skipped.some((s) => /没查/.test(s.text)), JSON.stringify(g.skipped))
}))

/* ------------------------------------------------- P0：token / 重启结果 / 交接三节 */

test('parseSessionLines：累计 usage 取最大值，且不碰正文', () => {
  const lines = [
    JSON.stringify({ type: 'session', id: 'session-x', createdAt: 1000 }),
    JSON.stringify({ type: 'assistant/message', time: 2000, data: { usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } } }),
    JSON.stringify({ type: 'assistant/message', time: 3000, data: { usage: { inputTokens: 5000, outputTokens: 20, totalTokens: 5020 } } }),
    JSON.stringify({ type: 'assistant/message', time: 4000, data: { usage: { inputTokens: 900, outputTokens: 10, totalTokens: 910 } } }),
  ]
  const m = parseSessionLines(lines)
  assert.equal(m.lastUsage.totalTokens, 910, 'lastUsage 取最后一条')
  assert.equal(m.maxTotalTokens, 5020, 'maxTotalTokens 取最大的一条')
})

test('buildHandoff：目标 / 关键文件 / 开放问题三节齐全', () => {
  const r = {
    cwd: 'D:/w', hours: 12,
    repos: [{ dir: 'D:/w', dirty: true, staged: 0, modified: 1, untracked: 0, ahead: 0, behind: 0, upstream: true, files: ['src/a.ts'] }],
    temp: [],
    sessionInfo: { id: 'session-x', calls: 10, span: 1, last: 1, title: '修登录' },
    handoff: { exists: false },
    must: [], glance: [], fine: [], skipped: [],
  }
  const text = buildHandoff(r, { now: 1792448000000, task: 't' })
  for (const h of ['## 目标', '## 关键文件', '## 开放问题']) assert.ok(text.includes(h), `缺 ${h}`)
  assert.ok(text.includes('修登录'), '会话标题要进「目标」')
  assert.ok(text.includes('src/a.ts'), '未提交文件要进「关键文件」')
})

test('readRestartResult：没有 / 坏了 / 成功 三种要分开', withTmp(async (dir) => {
  assert.equal(readRestartResult(join(dir, 'none')).found, false)
  writeFileSync(join(dir, 'restart-result.json'), '{ broken')
  assert.ok(readRestartResult(dir).error, '解析失败必须暴露，不能当成"没有"')
  writeFileSync(join(dir, 'restart-result.json'), JSON.stringify({ ok: true, phase: 'relaunched', relaunchedPid: 1 }))
  assert.equal(readRestartResult(dir).rec.ok, true)
}))

test('checkProfile：断裂时 next 给出 disabled: true 的恢复路径', withTmp(async (dir) => {
  const p = join(dir, 'profile')
  mkdirSync(p, { recursive: true })
  writeFileSync(join(p, 'package.json'), JSON.stringify({
    dependencies: { a: 'link:D:/no-such-dir' },
    dsh: { profile: { bundles: ['a'] } },
  }))
  const c = checkProfile(p)
  assert.match(c.must[0].next, /disabled: true/)
}))

/* ------------------------------------------------- P0：产物脱敏（v0.7 阶段 0） */

test('redactSecrets：KEY=value 形态的秘密要打码', () => {
  const out1 = redactSecrets('API_KEY=sk-abcdefghijklmnopqrstuvwx')
  assert.ok(out1.includes('<redacted>'))
  assert.ok(!out1.includes('abcdefghijklmnop'))
  assert.ok(redactSecrets('password: hunter2hunter2').includes('<redacted>'))
  assert.ok(redactSecrets('export GITHUB_TOKEN=ghp_0123456789abcdefghijABCDEFGHIJ').includes('<redacted>'))
})

test('redactSecrets：私钥块整段替换，保留起止标记', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nAAAA\n-----END RSA PRIVATE KEY-----'
  const out = redactSecrets(pem)
  assert.ok(out.includes('<redacted>'))
  assert.ok(!out.includes('MIIEow'))
  assert.ok(out.startsWith('-----BEGIN PRIVATE KEY-----'))
})

test('redactSecrets：不误伤阈值与计数措辞', () => {
  const text = '会话 400 次调用 · 上下文 token 计数 280k · max_tokens=4096'
  assert.equal(redactSecrets(text), text)
})

test('redactPaths：工作区内绝对路径转相对（两种斜杠都认）', () => {
  assert.equal(redactPaths('| 仓库 D:/dsh/tmp/x |', 'D:\\dsh'), '| 仓库 ./tmp/x |')
  assert.equal(redactPaths('| 仓库 D:\\dsh\\tmp\\x |', 'D:\\dsh'), '| 仓库 .\\tmp\\x |')
})

test('redactPaths：用户目录名要打码', () => {
  assert.equal(redactPaths('C:/Users/alice/a.txt', ''), 'C:/Users/<user>/a.txt')
  assert.equal(redactPaths('C:\\Users\\alice\\a.txt', ''), 'C:\\Users\\<user>\\a.txt')
})

test('redact：先路径后秘密，且幂等', () => {
  const once = redact('D:/dsh/tmp/a token=abcdefghijklmnop', { workspaceRoot: 'D:\\dsh' })
  assert.ok(once.includes('./tmp/a'), '工作区内路径要转相对')
  assert.ok(once.includes('<redacted>'), '秘密要打码')
  assert.equal(redact(once, { workspaceRoot: 'D:\\dsh' }), once, '重复调用不能再变形')
})

test('buildHandoff：带 workspaceRoot 时产物里是相对路径', () => {
  const r = {
    cwd: 'D:\\dsh',
    repos: [{ dir: 'D:/dsh/tmp/x', dirty: true, staged: 0, modified: 1, untracked: 0, ahead: 0, behind: 0, upstream: null }],
    temp: [],
    must: [],
    sessionInfo: null,
  }
  const text = buildHandoff(r, { now: 1792448000000, task: 't', workspaceRoot: 'D:\\dsh' })
  assert.ok(!text.includes('D:/dsh/tmp/x'), '绝对路径必须转相对')
  assert.ok(text.includes('./tmp/x'), '要留下可读的相对路径')
})


/* -------------------------------------------------------------- 定时任务 */

test('extractRecords：status / target 在 entry 外层，合并后不能丢（2026-12-01 实测：只取 record 会得到「22 条、0 active」）', () => {
  const raw = { tables: { tasks: {
    a: { record: { id: 'a', title: 'A' }, status: 'active', target: { kind: 'session', sessionId: 'session-1' } },
    b: { record: { id: 'b', title: 'B' }, status: 'ended', target: { kind: 'new' } },
  } } }
  const items = extractRecords(raw)
  assert.equal(items.length, 2)
  assert.equal(items[0].title, 'A', 'record 里的字段要保留')
  assert.equal(items[0].status, 'active', 'status 在外层 entry，必须合并回来')
  assert.equal(items[0].target.kind, 'session')
  assert.deepEqual(extractRecords({ items: [{ id: 'x', status: 'active' }] }).map((x) => x.id), ['x'], '兼容 items 形状')
})

test('sessionBoundSchedules：只报 active 且 kind=session，结束的一次性任务不算', () => {
  const items = [
    { id: 'a', status: 'active', target: { kind: 'session', sessionId: 's1' } },
    { id: 'b', status: 'active', target: { kind: 'new_once' } },
    { id: 'c', status: 'ended', target: { kind: 'session' } },
  ]
  assert.deepEqual(sessionBoundSchedules(items).map((x) => x.id), ['a'])
  assert.equal(activeSchedules(items).length, 2)
})

test('collect：定时任务绑在会话上进「必须处理」（kind=stay，拦结束会话）', withTmp(async (dir) => {
  const sched = join(dir, 'schedule.json')
  writeFileSync(sched, JSON.stringify({ tables: { tasks: {
    'schedule-x': { record: { id: 'schedule-x', title: '月度任务' }, status: 'active', target: { kind: 'session', sessionId: 'session-deadbeef' } },
  } } }))
  const opts = parseArgs(['--sessions-dir', join(dir, 'nope'), '--handoffs', join(dir, 'none')])
  opts.scheduleFile = sched
  const r = collect(opts, dir)
  const hit = r.must.find((x) => x.id === 'schedule-session-bound')
  assert.ok(hit, '必须报出来，且进的是必须处理')
  assert.equal(hit.kind, 'stay', '绑在本会话上的任务拦的是「结束会话」')
  assert.equal(conclude(r).level, 'stay-open', '结论必须是先别结束')
  assert.equal(r.glance.filter((x) => x.id === 'schedule-session-bound').length, 0)
  assert.match(hit.text, /1 条绑在\*?\*?本会话\*?\*?上/)
  assert.match(hit.text, /月度任务/)
  assert.equal(r.schedules.bound.length, 1)
}))

test('collect：任务库读不到要进 skipped，不能当成没问题', withTmp(async (dir) => {
  const opts = parseArgs(['--sessions-dir', join(dir, 'nope'), '--handoffs', join(dir, 'none')])
  opts.scheduleFile = join(dir, 'no-such-schedule.json')
  const r = collect(opts, dir)
  assert.ok(r.skipped.some((x) => x.id === 'schedule-unreadable'))
  assert.equal(r.must.length, 0)
}))

/* -------------------------------------------- 清单最左列：固定项名（0.9.3） */

test('labelFor：名字按 id 定死，跟状态无关', () => {
  // 同一个仓「干净 / 脏 / 没推」必须是同一个名字，否则清单左侧会随状态飘
  for (const id of ['repo-clean', 'repo-dirty', 'repo-ahead', 'repo-ahead-old', 'repo-upstream']) {
    assert.equal(labelFor(id), '仓库', id)
  }
  for (const id of ['temp-files', 'temp-clean', 'temp-none']) assert.equal(labelFor(id), '临时文件', id)
  assert.equal(labelFor('handoff-block'), '交接件')
  assert.equal(labelFor('session-missing'), '会话')
  assert.equal(labelFor('local-off'), '本机门')
  assert.equal(labelFor('schedule-session-bound'), '定时任务')
  assert.equal(labelFor('host-memory'), '宿主内存态')
  // app 口径：两段比一段更具体，先匹配
  assert.equal(labelFor('app-profile-broken'), 'profile')
  assert.equal(labelFor('app-sessions-open'), '会话库')
  assert.equal(labelFor('app-proc'), '运行实例')
  assert.equal(labelFor('app-restart-last'), '重启状态')
  assert.equal(labelFor('app-hoststate'), '宿主内存态')
  // 没有 id 就不编名字（宁可不显示，也别显示一个错的）
  assert.equal(labelFor(''), null)
  assert.equal(labelFor(undefined), null)
})

test('withLabel：text 自己以名字开头时不重复印', () => {
  assert.equal(withLabel('仓库', 'D:/w 干净'), '[仓库] D:/w 干净')
  assert.equal(withLabel('定时任务', '定时任务：16 条 active'), '[定时任务] 16 条 active')
  assert.equal(withLabel('临时文件', '临时文件：3 个'), '[临时文件] 3 个')
  assert.equal(withLabel(null, '原样'), '原样')
})

test('render：要处理 / 要看一眼 / 没查的 每行都带方括号项名，同项同名', () => {
  const r = {
    cwd: 'D:/w', hours: 12, repos: [], temp: [],
    session: {}, sessionInfo: { id: 'session-x', calls: 1, span: 1 },
    handoff: { exists: false, note: '台账没有本会话交接件' },
    must: [{ id: 'repo-dirty', text: 'D:/w → 1 已修改' }],
    glance: [{ id: 'schedule-session-bound', text: '定时任务：1 条绑在会话上' }],
    fine: [{ id: 'repo-clean', text: 'D:/w2 干净' }],
    skipped: [{ id: 'temp-none', text: '没有 --temp，这项没查' }],
  }
  const out = render(r, TEXT.zh, 'no-delete', TEXT.zh.verdictNoDelete(1))
  const rows = out.split('\n').filter((l) => /^ {2}[✓✗!·] /.test(l))
  assert.equal(rows.length, 3, `不用管不该再打印：\n${out}`)
  assert.doesNotMatch(out, /不用管|D:\/w2/, '没问题的项既不列表也不出现对象名')
  for (const row of rows) assert.match(row, /^ {2}[✓✗!·] \[[^\]]+\] /, `缺项名：${row}`)
  // 同一个仓库出现在不同分组时名字一样（不用管已不打印，用「没查的」里的同族项对照）
  assert.match(out, /\[仓库\] D:\/w → 1 已修改/)
  assert.match(out, /\[定时任务\] 1 条绑在会话上/, '重复的前缀要切掉')
  assert.match(out, /\[临时文件\] 没有 --temp，这项没查/)
})

test('collect：每个检查项都有固定名字（新增检查项漏登记名字会被这条拦下）', withTmp(async (dir) => {
  const opts = parseArgs(['--sessions-dir', join(dir, 'nope'), '--handoffs', join(dir, 'none')])
  const r = collect(opts, dir)
  for (const group of ['must', 'glance', 'fine', 'skipped']) {
    for (const it of r[group]) {
      assert.ok(labelFor(it.id), `${group}/${it.id} 没登记固定名字：${it.text}`)
    }
  }
}))

/* ------------------------------ app 口径：上次重启结果的假阳性（0.9.5） */

/** 造一个只含记忆重启结果的最小环境，跑 collectApp。 */
function appWithRestart(dir, rec) {
  const rdir = join(dir, 'restart')
  mkdirSync(rdir, { recursive: true })
  if (rec) writeFileSync(join(rdir, 'restart-result.json'), JSON.stringify(rec))
  const opts = parseArgs([
    'app', '--app-name', '__no_such_app__',
    '--profile', join(dir, 'no-profile'),
    '--sessions-dir', join(dir, 'no-sessions'),
    '--restart-dir', rdir,
  ])
  return collectApp(opts, dir)
}

test('collectApp：过期的重启记录不拦退出（18 天前那条误报的回归）', withTmp(async (dir) => {
  const old = new Date(Date.now() - 30 * 86400000).toISOString()
  const r = appWithRestart(dir, { ok: true, phase: 'relaunched-no-window', finishedAt: old })
  assert.equal(r.must.length, 0, `过期记录不该进必须处理：${JSON.stringify(r.must)}`)
  assert.ok(r.glance.some((x) => x.id === 'app-restart-last' && /已过期/.test(x.text)), JSON.stringify(r.glance))
}))

test('collectApp：新鲜的重启失败仍然拦退出', withTmp(async (dir) => {
  const fresh = new Date(Date.now() - 3600000).toISOString()
  const r = appWithRestart(dir, { ok: false, phase: 'crashed', finishedAt: fresh })
  assert.ok(r.must.some((x) => x.id === 'app-restart-last'), JSON.stringify(r.must))
}))

test('collectApp：ok=true 但没窗口且此刻没有进程 = 仍是必须处理', withTmp(async (dir) => {
  const fresh = new Date(Date.now() - 3600000).toISOString()
  const r = appWithRestart(dir, { ok: true, phase: 'relaunched-no-window', finishedAt: fresh })
  assert.ok(r.must.some((x) => x.id === 'app-restart-last'), `应用不在跑时不该放过：${JSON.stringify(r.must)}`)
}))

test('readPatchNames：只认 name: 行，注释里的路径不算', withTmp(async (dir) => {
  writeFileSync(join(dir, 'cordis.patch.yml'), [
    '# 见 D:/some/path/to/cordis.patch.yml.bak 备份',
    '- id: a',
    '  name: "@scope/pkg-a"',
    '- id: b',
    '  name: pkg-b',
    '  config:',
    '    name: not-a-package-name-field',
  ].join('\n'))
  const names = readPatchNames(dir)
  assert.ok(names.has('@scope/pkg-a'))
  assert.ok(names.has('pkg-b'))
  assert.equal(names.has('not-a-package-name-field'), false, 'config 里的 name 不是包名')
}))

test('checkProfile：patch 层注入的依赖不算「装了不装载」', withTmp(async (dir) => {
  const p = join(dir, 'profile')
  for (const n of ['ok', 'patched', 'dead']) {
    mkdirSync(join(p, 'node_modules', n), { recursive: true })
    writeFileSync(join(p, 'node_modules', n, 'package.json'), '{}')
  }
  writeFileSync(join(p, 'package.json'), JSON.stringify({
    dependencies: { ok: '1.0.0', patched: '1.0.0', dead: '1.0.0' },
    dsh: { profile: { bundles: ['ok', '@deepseek-ai/dsh-base'] } },
  }))
  writeFileSync(join(p, 'cordis.patch.yml'), '- id: x\n  name: patched\n')
  const c = checkProfile(p)
  assert.ok(c.fine.some((f) => /由 cordis.patch.yml 注入/.test(f.text) && /patched/.test(f.text)), JSON.stringify(c.fine))
  const unloaded = c.glance.find((g) => g.id === 'app-profile-unloaded')
  assert.ok(unloaded, `没装载的那 1 个要报：${JSON.stringify(c.glance)}`)
  assert.match(unloaded.text, /dead/)
  assert.doesNotMatch(unloaded.text, /patched/, 'patch 注入的不该再被报成不会装载')
}))

test('checkProfile：ignoreUnloaded 名单里的禁用插件不再提示「装了没装载」', withTmp(async (dir) => {
  const p = join(dir, 'profile')
  for (const n of ['ok', 'disabled-plugin']) {
    mkdirSync(join(p, 'node_modules', n), { recursive: true })
    writeFileSync(join(p, 'node_modules', n, 'package.json'), '{}')
  }
  writeFileSync(join(p, 'package.json'), JSON.stringify({
    dependencies: { ok: '1.0.0', 'disabled-plugin': '1.0.0' },
    dsh: { profile: { bundles: ['ok', '@deepseek-ai/dsh-base'] } },
  }))
  writeFileSync(join(p, '.closeout-ignore.json'), JSON.stringify({
    ignoreUnloaded: ['disabled-plugin'],
  }))
  const c = checkProfile(p)
  assert.equal(c.glance.some((g) => g.id === 'app-profile-unloaded'), false, JSON.stringify(c.glance))
  assert.equal(c.must.length, 0, JSON.stringify(c.must))
}))

test('collectApp：待重启标记过期要说明，而不是继续说「重启前不生效」', withTmp(async (dir) => {
  const rdir = join(dir, 'restart')
  mkdirSync(rdir, { recursive: true })
  const old = Date.now() - 18 * 86400000
  writeFileSync(join(rdir, 'pending-restart.json'), JSON.stringify({ atMs: old, reason: 'config-reload', count: 3, dismissedAt: null }))
  const opts = parseArgs([
    'app', '--app-name', '__no_such_app__',
    '--profile', join(dir, 'no-profile'),
    '--sessions-dir', join(dir, 'no-sessions'),
    '--restart-dir', rdir,
  ])
  const r = collectApp(opts, dir)
  const hit = r.glance.find((g) => g.id === 'app-restart')
  assert.ok(hit, JSON.stringify(r.glance))
  assert.match(hit.text, /已过期/)
  assert.match(hit.text, /18 天前/)
}))

/* ------------------------- 只管本会话（2026-12-02 用户定） */

test('collectRecap：只收真实用户消息，注入内容不算一次方向；每轮附上那一轮动过的文件', withTmp(async (dir) => {
  const zlib = await import('node:zlib')
  if (typeof zlib.zstdCompressSync !== 'function') return // Node < 22
  const id = 'session-recap-0001'
  const sdir = join(dir, '--proj--', id)
  mkdirSync(sdir, { recursive: true })
  const now = Date.now()
  const um = (text, kind = 'user') => JSON.stringify({
    type: 'user/message',
    time: now - 5000,
    data: { role: 'user', source: { kind }, content: [{ type: 'text', text }] },
  })
  const lines = [
    JSON.stringify({ type: 'session', id, createdAt: now - 9000, cwd: dir }),
    JSON.stringify({ type: 'session/title', data: { title: '把收尾改成复盘' } }),
    JSON.stringify({ type: 'turn/start', time: now - 8000 }),
    um('先看看归档那个判断'),
    JSON.stringify({ type: 'tool/call', time: now - 7000, data: { name: 'edit', arguments: JSON.stringify({ file_path: join(dir, 'a.js') }) } }),
    um('<system-reminder>注入的提醒不算方向</system-reminder>', 'system'),
    JSON.stringify({ type: 'turn/start', time: now - 6000 }),
    um('改成读正文的复盘'),
    JSON.stringify({ type: 'tool/call', time: now - 5000, data: { name: 'pwsh', arguments: JSON.stringify({ command: `node ${join(dir, 'b.mjs')} ` }) } }),
  ]
  writeFileSync(join(sdir, 'session.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(lines.join('\n'))))

  // 噪声判定本身
  assert.equal(isRealUserMessage({ role: 'user', content: [{ type: 'text', text: '正常一句' }] }), true)
  assert.equal(isRealUserMessage({ role: 'user', content: [{ type: 'text', text: '<system-reminder>x' }] }), false)
  assert.equal(isRealUserMessage({ role: 'user', content: [{ type: 'text', text: 'Spine extract. 这是旧内容摘录' }] }), false)

  const r = collectRecap(join(sdir, 'session.jsonl.zstd'), { cwd: dir })
  assert.equal(r.ok, true)
  assert.equal(r.title, '把收尾改成复盘')
  assert.deepEqual(r.turns.map((t) => t.text), ['先看看归档那个判断', '改成读正文的复盘'], '注入内容不能算一次方向')
  assert.deepEqual(r.turns[0].writes, ['a.js'], '每轮附上那一轮改过的文件（相对 cwd）')
  assert.deepEqual(r.turns[1].writes, ['b.mjs'])
  assert.ok(r.files.some((f) => f.path === 'a.js' && f.hits === 1), '文件热度表要算上')
  assert.equal(r.phases.length, 2, '两轮改的文件毫无交集 → 两段，而不是「说一句算一次方向」')
}))

test('buildPhases：按「这一轮还在不在改同一批文件」切段，不按句子数', () => {
  const T = (at, text, writes) => ({ at, text, writes })
  const turns = [
    T(1, 'a', ['x.js']),
    T(2, 'b', ['x.js', 'y.js']), // 与上一轮有交集 → 同一件事的推进
    T(3, 'c', []), // 没动文件 → 并入当前段（纯讨论不另起一段）
    T(4, 'd', ['z.js']), // 完全不交集 → 换了一摊事
    T(5, 'e', ['z.js']),
  ]
  const p = buildPhases(turns)
  assert.equal(p.length, 2, '5 轮 2 段：交集结段，不是一句一段')
  assert.deepEqual(p[0].files.sort(), ['x.js', 'y.js'])
  assert.equal(p[0].n, 3)
  assert.equal(p[1].n, 2)
  assert.equal(p[1].at, 4, '段的起点是那轮换事的第一句')
  assert.equal(buildPhases([]).length, 0)
  assert.equal(buildPhases([T(1, 'only', ['q.js'])]).length, 1)
})

/** 造一个能读出归属的会话：一条 session 头 + 一条 turn/start + 若干 tool/call。 */
async function writeSessionFixture(root, id, cwd, calls = []) {
  const zlib = await import('node:zlib')
  if (typeof zlib.zstdCompressSync !== 'function') return false
  const sdir = join(root, '--proj--', id)
  mkdirSync(sdir, { recursive: true })
  const now = Date.now()
  const lines = [
    JSON.stringify({ type: 'session', id, createdAt: now - 60000, cwd }),
    JSON.stringify({ type: 'turn/start', time: now - 59000 }),
    ...calls.map((c, i) => JSON.stringify({ type: 'tool/call', time: now - 58000 + i, data: { name: c.name, arguments: JSON.stringify(c.args) } })),
  ]
  writeFileSync(join(sdir, 'session.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(lines.join('\n'))))
  return true
}

test('collect：定时任务只报绑在**本会话**上的，绑在别的会话的不算', withTmp(async (dir) => {
  const id = 'session-11112222-3333-4444-5555-666677778888'
  const sessions = join(dir, 'sessions')
  if (!(await writeSessionFixture(sessions, id, dir, []))) return // Node < 22

  const sched = join(dir, 'schedule.json')
  writeFileSync(sched, JSON.stringify({ tables: { tasks: {
    'schedule-mine': { record: { id: 'schedule-mine', title: '我这条' }, status: 'active', target: { kind: 'session', sessionId: id } },
    'schedule-other': { record: { id: 'schedule-other', title: '别人的' }, status: 'active', target: { kind: 'session', sessionId: 'session-deadbeef' } },
  } } }))
  const opts = parseArgs([
    '--sessions-dir', sessions, '--session', id,
    '--handoffs', join(dir, 'none'), '--schedule-file', sched, '--repo', join(dir, 'no-repo'),
  ])
  const r = collect(opts, dir)
  const hit = r.must.find((x) => x.id === 'schedule-session-bound')
  assert.ok(hit, JSON.stringify(r.must))
  assert.match(hit.text, /我这条/)
  assert.doesNotMatch(hit.text, /别人的/, '绑在别的会话上的不归本次收尾管')
  assert.equal(r.schedules.bound.length, 1)
  assert.equal(r.schedules.boundOthers, 1)
}))

test('collect：本会话没碰过的仓，连「没配上游」都不提', withTmp(async (dir) => {
  const repoA = join(dir, 'repoA')
  const repoB = join(dir, 'repoB')
  for (const p of [repoA, repoB]) {
    mkdirSync(p, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: p })
  }
  const id = 'session-99990000-1111-2222-3333-444455556666'
  const sessions = join(dir, 'sessions')
  const ok = await writeSessionFixture(sessions, id, dir, [
    { name: 'write', args: { file_path: join(repoB, 'made-by-me.txt') } },
  ])
  if (!ok) return // Node < 22
  const opts = parseArgs([
    '--sessions-dir', sessions, '--session', id,
    '--handoffs', join(dir, 'none'), '--schedule-file', join(dir, 'no-sched.json'),
    '--repo', repoA, '--repo', repoB,
  ])
  const r = collect(opts, dir)
  const upstream = r.skipped.filter((x) => x.id === 'repo-upstream')
  assert.ok(upstream.some((x) => x.text.includes('repoB')), `本会话碰过的仓要说：${JSON.stringify(upstream)}`)
  assert.ok(!upstream.some((x) => x.text.includes('repoA')), `没碰过的仓不该提：${JSON.stringify(upstream)}`)
}))

test('collectCallRefs：只收含写类 cmdlet 那一段里的路径（0.9.9 回归）', withTmp(async (dir) => {
  const zlib = await import('node:zlib')
  if (typeof zlib.zstdCompressSync !== 'function') return // Node < 22
  const id = 'session-77778888-9999-aaaa-bbbb-ccccddddeeee'
  const root = join(dir, 'sessions')
  await writeSessionFixture(root, id, dir, [
    { name: 'pwsh', args: { command: 'Set-Content D:/dsh/out/x.txt -Value 1\nnode D:/dsh/tools/session-tag.mjs' } },
  ])
  const r = collectCallRefs(join(root, '--proj--', id, 'session.jsonl.zstd'))
  const list = [...r.writes]
  assert.ok(list.some((p) => p.replace(/\\/g, '/').endsWith('out/x.txt')), `写的那段要收：${list}`)
  assert.ok(!list.some((p) => /session-tag\.mjs$/.test(p)), `只读被跑起来的脚本不该算写得：${list}`)
}))

test('collectCallRefs：apply_patch 的补丁头行也算「本会话改过」（0.3.0 兼容）', withTmp(async (dir) => {
  const zlib = await import('node:zlib')
  if (typeof zlib.zstdCompressSync !== 'function') return // Node < 22
  const id = 'session-aaaabbbb-cccc-dddd-eeee-ffff00001111'
  const root = join(dir, 'sessions')
  const patch = [
    '*** Begin Patch',
    '*** Update File: src/a.mjs',
    '*** Add File: src/b.py',
    '*** Delete File: old/c.json',
    '*** Move to: src/d.mjs',
    '*** End Patch',
  ].join('\n')
  await writeSessionFixture(root, id, dir, [{ name: 'apply_patch', args: { patch } }])
  const r = collectCallRefs(join(root, '--proj--', id, 'session.jsonl.zstd'))
  const list = [...r.writes].map((p) => p.replace(/\\/g, '/')).sort()
  assert.deepEqual(list, ['old/c.json', 'src/a.mjs', 'src/b.py', 'src/d.mjs'])
}))
