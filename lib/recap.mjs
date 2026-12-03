/**
 * 复盘层（`--recap`）：回答「我在干嘛」。
 *
 * 为什么单独一层：体检回答的是「能不能关」，它只用磁盘事实 + 会话元数据，
 * **刻意不读对话正文**。但「我为什么从 A 转到 B」只写在对话里 —— 会话长到几百轮、
 * 方向换过几次之后，人和模型都会忘（2026-12-04 用户点出这是他用收尾的真实原因）。
 * 所以复盘明确**读正文**，作为显式开关存在，不混进体检的结论。
 *
 * 隐私边界（和体检不同，必须写清楚）：
 *   - 只在本机**打印**，不写文件、不进交接件 / 报告、不落任何缓存；
 *   - 只有显式 `--recap` 才读正文；不加时体检照旧不读；
 *   - 只取**用户消息**（自己的话），不取模型正文。
 */
import { decodeFrames, hasZstd } from './session.mjs'

/** 这些不是「你说的话」：注入的提醒、复盘卡、系统追加的说明。 */
const NOISE_RE = /^\s*(<system-reminder>|<goal_blocked>|This excerpt is not|Spine extract)/i
const NOISE_HINT_RE = /这是旧内容摘录|Spine extract|Kept lines 照原句抄出/

/** Windows 盘符 / 类 Unix 绝对路径（截到空白或引号）。 */
const ABS_PATH_RE = /(?:[A-Za-z]:[\\/]|\/)[^\s"'<>|;,*?]+/g

/** 路径最后一段像个文件（有扩展名）才算「动过文件」。 */
const looksLikeFile = (p) => /\.[A-Za-z0-9]{1,8}$/.test(String(p).split(/[\\/]/).pop() ?? '')

/** 消息正文：拼起 content 里所有 text 片段。 */
function textOf(d) {
  const parts = Array.isArray(d?.content) ? d.content : []
  return parts.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n')
}

/** 是不是「这个会话自己人说的」一句话。 */
export function isRealUserMessage(d) {
  if (!d || d.role !== 'user') return false
  if (d.source && d.source.kind && d.source.kind !== 'user') return false
  const t = textOf(d).trim()
  if (!t) return false
  if (NOISE_RE.test(t) || NOISE_HINT_RE.test(t)) return false
  return true
}

/** 一行摘要：压空白、截断。 */
function oneLine(s, max = 80) {
  const t = String(s).replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`
}

/** 从一次工具调用的参数里取出「写过的文件」（只看路径，不读别的）。 */
function writesOf(args) {
  let raw = ''
  try {
    raw = JSON.stringify(args ?? {})
  } catch {
    return []
  }
  const out = []
  const re = new RegExp(ABS_PATH_RE.source, 'g')
  let m
  while ((m = re.exec(raw)) !== null) {
    // 只看真·绝对路径：`./lib/x.mjs` 里的 `/lib/x.mjs` 是相对路径的尾巴，不是另一个文件。
    const isDrive = /^[A-Za-z]:/.test(m[0])
    const before = m.index > 0 ? raw[m.index - 1] : ''
    if (!isDrive && before && !/[\s"'(=,\[]/.test(before)) continue
    // JSON 里反斜杠是双写的（`D:\\dsh\\a.js`）：先把连续分隔符压成一个，再看是不是文件。
    // 末尾还会粘上 JSON 的转义反斜杠（`render.mjs\\"`）—— 先削掉，否则扩展名判不出来。
    const p = m[0].replace(/[\\/]{2,}/g, '/').replace(/\\/g, '/').replace(/[\\/]+$/, '')
    if (looksLikeFile(p)) out.push(p)
  }
  return out
}

/** 归一化：落在 cwd 里的显示成相对路径；否则只留末三段（左边加 `…/`），别把整条绝对路径印出来。 */
function relPath(p, cwd) {
  const norm = (s) => String(s).replace(/\\/g, '/')
  // 有些工具参数会把路径写成 `e:/D:/x` 这种双重前缀，取最后一个盘符段
  const a = (norm(p).match(/[A-Za-z]:\/[^:]+$/) ?? [norm(p)])[0].replace(/^[a-z]:\//, (m) => m.toUpperCase())
  const b = norm(cwd || '')
  if (b && (a === b || a.toLowerCase().startsWith(b.toLowerCase() + '/'))) return a.slice(b.length + 1)
  const segs = a.split('/').filter(Boolean)
  return segs.length <= 3 ? a : `…/${segs.slice(-3).join('/')}`
}

/**
 * 把「每句话」切成「阶段」——**方向变迁**要的是转折，不是流水账（2026-12-04 用户指出）。
 *
 * 机器能可靠判的转折信号只有一个：**这一轮还在不在改同一批文件**。
 *   相邻两轮改过的文件有交集 → 同一件事的推进，并进当前阶段；
 *   完全不交集（且两边都动过文件）→ 你换了一摊事，开新阶段。
 * 已知盲区：纯讨论、不动文件的转向会被并进上一段（那时没有别的客观证据可用）。
 * @param {{at: number|null, text: string, writes: string[]}[]} turns
 * @returns {{at: number|null, from: number|null, text: string, n: number, files: string[]}[]}
 */
export function buildPhases(turns) {
  const phases = []
  let prevFiles = null
  for (const t of turns ?? []) {
    const files = new Set(t.writes ?? [])
    const overlap = prevFiles ? [...files].some((x) => prevFiles.has(x)) : false
    const newPhase = !prevFiles || (files.size > 0 && prevFiles.size > 0 && !overlap)
    if (newPhase) phases.push({ at: t.at, from: t.at, text: t.text, n: 0, files: new Set() })
    const p = phases[phases.length - 1]
    p.n += 1
    p.from = t.at
    for (const x of files) p.files.add(x)
    if (files.size) prevFiles = files
  }
  return phases.map((p) => ({ ...p, files: [...p.files] }))
}

/**
 * 从会话文件生成复盘数据。
 * @param {string} file session.v4.jsonl.zstd
 * @param {{cwd?: string}} [opt]
 * @returns {{ok: boolean, reason?: string, title: string|null, startedAt: number|null, lastAt: number|null,
 *   calls: number, turns: Array<{at: number|null, text: string, writes: string[]}>, files: {path: string, hits: number}[]}}
 */
export function collectRecap(file, opt = {}) {
  const empty = { ok: false, title: null, startedAt: null, lastAt: null, calls: 0, turns: [], files: [] }
  if (!hasZstd) return { ...empty, reason: '当前 Node 没有 zstd（需 ≥ 22）' }
  let lines
  try {
    lines = decodeFrames(file).join('').split('\n')
  } catch {
    return { ...empty, reason: `会话文件读不出来：${file}` }
  }

  const turns = []
  const fileHits = new Map()
  let title = null
  let startedAt = null
  let lastAt = null
  let calls = 0

  for (const line of lines) {
    if (!line.trim()) continue
    let o
    try {
      o = JSON.parse(line)
    } catch {
      continue // 试探式：损坏行跳过，不影响其余事件
    }
    const d = o.data ?? {}
    if (typeof o.time === 'number') {
      if (startedAt === null || o.time < startedAt) startedAt = o.time
      if (lastAt === null || o.time > lastAt) lastAt = o.time
    }
    if (o.type === 'session/title') {
      if (d.title && !title) title = d.title
    } else if (o.type === 'turn/start') {
      turns.push({ at: typeof o.time === 'number' ? o.time : null, text: '', writes: [] })
    } else if (o.type === 'user/message') {
      if (!isRealUserMessage(d)) continue
      const text = oneLine(textOf(d))
      // 同一轮里可能有多条：优先并入这一轮；没有轮就补一个
      const cur = turns[turns.length - 1]
      if (cur && !cur.text) cur.text = text
      else turns.push({ at: typeof o.time === 'number' ? o.time : null, text, writes: [] })
    } else if (o.type === 'tool/call') {
      calls++
      const cur = turns[turns.length - 1]
      if (!cur) continue
      for (const p of writesOf(d.arguments)) {
        const rp = relPath(p, opt.cwd)
        if (!cur.writes.includes(rp)) cur.writes.push(rp)
        fileHits.set(rp, (fileHits.get(rp) ?? 0) + 1)
      }
    }
  }

  // 没有正文的轮（turn/start 但用户话被过滤掉）不必占位
  const real = turns.filter((t) => t.text)
  const clean = real.map((t) => ({ ...t, writes: t.writes.slice(0, 4) }))
  return {
    ok: true,
    title,
    startedAt,
    lastAt,
    calls,
    turns: clean,
    phases: buildPhases(clean),
    files: [...fileHits.entries()]
      .map(([path, hits]) => ({ path, hits }))
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 8),
  }
}

/** 路径 → 相对显示的兜底（给 bin 用）。 */
export const toRel = relPath
