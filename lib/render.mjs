/**
 * 渲染层：先给**结论**，再给分组清单。
 *
 * 为什么先给结论：这个工具被用到的时刻是「我要不要关掉它」，答案是一个判断，
 * 不是一串警告。清单只是判断的依据，所以放在判断下面。
 */
import { labelFor, withLabel } from './labels.mjs'

export const TEXT = {
  en: {
    title: 'closeout — pre-close checks',
    verdict: 'Verdict',
    must: 'Must handle',
    glance: 'Worth a look',
    fine: 'Nothing to do',
    skipped: 'Not checked (not the same as fine)',
    repos: 'Repositories',
    temp: 'Recently written files',
    handoff: 'Handoff ledger',
    readout: 'Session readout',
    clean: 'clean',
    none: 'none',
    sessionLine: (s) => `session ${shortId(s.id)} · ${s.calls ?? '?'} tool calls · ${s.span ?? '?'} day(s)${s.maxTotalTokens ? ` · ctx ${Math.round(s.maxTotalTokens / 1000)}k` : ''} · last ${fmtTime(s.last)}`,
    guessed: '(latest session guessed by file time)',
    verdictStayOpen: (n) => `do not move on yet — ${n} item(s) still need this session open`,
    verdictNoArchive: (n) => `safe to stop here; do NOT archive — ${n} item(s) you will have to come back for (back = unarchive first)`,
    verdictNoDelete: (n) => `safe to archive; do NOT delete — ${n} item(s) still only live on disk`,
    verdictSafeAll: 'safe to stop, archive or delete',
    verdictExit: (n) => `do not close DSH yet — ${n} item(s) would keep it from coming back`,
    verdictRestart: (n) => `safe to close; do NOT restart yet — ${n} item(s) would stall the restart`,
    ladderTitle: 'How far you can go (heavier downwards)',
    sameReason: 'same as above',
    checkNote: (n) => `${n} to eyeball first`,
    allPass: 'all five pass: stop / archive / delete / close DSH / restart DSH',
    action_stop: 'stop session',
    action_archive: 'archive',
    action_delete: 'delete',
    action_exit: 'close DSH',
    action_restart: 'restart DSH',
    recapHead: (id, span, phases, calls) => `recap — where am I · session ${id} · ${span} · ${phases} change(s) of direction · ${calls} tool calls`,
    recapGoal: 'Goal (session title)',
    recapPhases: (n) => `Changes of direction: ${n} (split by "is this turn still touching the same files")`,
    recapPhaseMeta: (span, n) => `${span} · ${n} turn(s)`,
    recapPhaseWhy: (s) => `started when you said: ${s}`,
    recapNew: (s) => `new: ${s}`,
    recapDrop: (s) => `let go: ${s}`,
    recapNow: 'Where you are',
    recapLastMsg: (s) => `your last message: ${s}`,
    recapFiles: (n) => `${n} files touched this session`,
    recapNext: 'Next step — the tool cannot answer this; ask yourself four questions',
    recapEmpty: 'no readable user messages in this session',
    recapHint: 'Recap prints locally only: it writes nothing and never enters a handoff file.',
    recapQuestions: [
      'the last thing you said you would do — is it done?',
      'anything started but never verified?',
      'anything waiting for my decision?',
      'is what you are doing now still the same thread as your first message?',
    ],
    nextTemp: 'move what is worth keeping into the project, delete the rest on purpose (files marked [script]: confirm you actually ran them)',
    cwdMismatch: (d) => `note: this session records ${d}, not the current directory — its counts may not apply here`,
    hint: 'Five actions, heavier downwards: stop → archive → delete → close DSH → restart DSH. Session and app rows are judged independently.',
  },
  zh: {
    title: '收口 —— 关会话之前的体检',
    verdict: '结论',
    must: '必须处理',
    glance: '顺手看一眼',
    fine: '不用管',
    skipped: '没查的（不等于没问题）',
    repos: '仓库',
    temp: '最近写出来的文件',
    handoff: '交接件台账',
    readout: '会话读数',
    clean: '干净',
    none: '无',
    sessionLine: (s) => `会话 ${shortId(s.id)} · ${s.calls ?? '?'} 次调用 · 跨 ${s.span ?? '?'} 天${s.maxTotalTokens ? ` · 上下文 ${Math.round(s.maxTotalTokens / 1000)}k` : ''} · 末次 ${fmtTime(s.last)}`,
    guessed: '（按文件时间推测的「最近会话」）',
    verdictStayOpen: (n) => `先别结束 —— 还有 ${n} 件事必须回到本会话才能办`,
    verdictNoArchive: (n) => `可以结束；先别归档 —— 还有 ${n} 件事将来要回来处理（归档后得先取消归档才碰得到）`,
    verdictNoDelete: (n) => `可以归档；先别删 —— 还有 ${n} 件东西只活在磁盘上`,
    verdictSafeAll: '可以结束、归档、删除',
    verdictExit: (n) => `先别关闭 DSH —— ${n} 项会让它启不来`,
    verdictRestart: (n) => `可以关闭；先别重启 —— ${n} 项会让重启卡住`,
    ladderTitle: '能到哪一步（越往下越重）',
    sameReason: '同上',
    checkNote: (n) => `顺手看一眼 ${n} 项`,
    allPass: '五步全通：结束 / 归档 / 删除 / 关闭 / 重启',
    action_stop: '结束会话',
    action_archive: '归档',
    action_delete: '删除',
    action_exit: '关闭 DSH',
    action_restart: '重启 DSH',
    recapHead: (id, span, phases, calls) => `复盘 —— 我在干嘛 · 会话 ${id} · ${span} · ${phases} 段 · ${calls} 次工具调用`,
    recapGoal: '目标（会话标题）',
    recapPhases: (n) => `换过 ${n} 段（按「这一轮还在不在改同一批文件」切；纯讨论的转向会被并进上一段）`,
    recapPhaseMeta: (span, n) => `${span} · ${n} 轮`,
    recapPhaseWhy: (s) => `起因：「${s}」`,
    recapNew: (s) => `新碰：${s}`,
    recapDrop: (s) => `放手：${s}`,
    recapNow: '现在到哪',
    recapLastMsg: (s) => `最后一次你说话：${s}`,
    recapFiles: (n) => `本会话动过 ${n} 个文件`,
    recapNext: '下一步 —— 工具填不出来，四问自答',
    recapEmpty: '这个会话里没读到你说的话（可能读不到正文，或全是注入内容）',
    recapHint: '复盘只在本机打印：不写文件、不进交接件、不落缓存。',
    recapQuestions: [
      '最后一件你说了要做的，做完了吗？',
      '有没有起了头、没验过的？',
      '有没有在等你拍板的？',
      '现在做的事，跟最开始那句话还是一根线吗？',
    ],
    nextTemp: '值得留的移进项目目录或归档区，一次性的明确删掉（标了 [脚本] 的，确认跑过没）',
    cwdMismatch: (d) => `注意：这个会话记录的目录是 ${d}，不是当前目录 —— 它的计数未必适用于这里`,
    hint: '五个动作越往下越重：结束 → 归档 → 删除 → 关闭 → 重启；会话轴与应用轴各判各的，互不串味。',
  },
}

/**
 * app 口径（关闭整个 DSH）的文案。合并用法：`{ ...TEXT.zh, ...TEXT.app.zh }`
 * —— 只覆盖标题 / 结论句 / 尾注，四组标签与会话行沿用上面的表。
 */
TEXT.app = {
  en: {
    title: 'exit — checks before closing DSH itself',
    verdictNoExit: (n) => `do NOT exit yet — ${n} item(s) would break the next start`,
    verdictCheck: (n) => `safe to exit; confirm ${n} thing(s) first`,
    verdictSafeExit: 'safe to exit',
    hint: 'Read-only: kills no process, edits no config, writes no file.',
  },
  zh: {
    title: '退出 —— 关闭 DSH 之前的自检',
    verdictNoExit: (n) => `先别退出 —— ${n} 项会让下次启动起不来`,
    verdictCheck: (n) => `可以退出；关之前先确认 ${n} 件事`,
    verdictSafeExit: '可以直接退出',
    hint: '只读：不杀进程、不改配置、不写文件。',
  },
}

/** 会话 id 的短形式：`session-` 前缀对辨认没有帮助，去掉后取前 8 位。 */
export function shortId(id) {
  if (!id) return '?'
  return String(id).replace(/^session-/, '').slice(0, 8) || '?'
}

/** 临时目录里这些扩展名算「脚本」：值得单独标一下，因为"写了没跑"是最难发现的一类。 */
const SCRIPT_RE = /\.(ps1|psm1|sh|bash|zsh|py|mjs|cjs|js|ts|bat|cmd|rb|pl|lua)$/i

/** 本地时间（不写 UTC，否则跨时区看会差一截）。 */
export function fmtTime(ms) {
  if (!ms) return '-'
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const BAR = '─'.repeat(44)

/** 没算阶段时的兜底：一轮一段（宁可多切，也不假装能合并）。 */
function buildFallbackPhases(turns) {
  return (turns ?? []).map((t) => ({ at: t.at, from: t.at, text: t.text, n: 1, files: t.writes ?? [] }))
}

/** 显示宽度：中日韩字符占两列 —— 只用来对齐阶梯那五行的动作名。 */
function dispWidth(s) {
  let w = 0
  for (const ch of String(s)) {
    w += /[\u1100-\u115f\u2e80-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1
  }
  return w
}

/** 截短一条 blocker：阶梯行只答「是什么」，完整版在下面的清单里。 */
function brief(text, max = 44) {
  const s = String(text ?? '')
  if (dispWidth(s) <= max) return s
  let w = 0
  let cut = ''
  for (const ch of s) {
    const d = dispWidth(ch)
    if (w + d > max - 1) break
    cut += ch
    w += d
  }
  return `${cut}…`
}

/**
 * 复盘（`--recap`）：回答「我在干嘛」，而不是「能不能关」。
 *
 * 三块固定内容：目标（会话标题）→ 方向变迁（你说一句 = 一次方向，附那一轮动过的文件）
 * → 现在到哪（最后一次发言 + 动过的文件）。「下一步」工具填不出来，只给四问让人自答。
 * @param {object} recap collectRecap 的结果
 * @param {object} t 文案表
 * @param {{sessionId?: string, calls?: number, color?: boolean}} [meta]
 * @returns {string}
 */
export function renderRecap(recap, t, meta = {}) {
  const color = meta.color === true
  const dim = color ? '\u001b[2m' : ''
  const off = color ? '\u001b[0m' : ''
  const out = []
  const hhmm = (ms) => (ms ? fmtTime(ms).slice(11) : '--:--')

  const id = meta.sessionId ?? recap.sessionId ?? ''
  const span = recap.startedAt && recap.lastAt ? `${hhmm(recap.startedAt)} → ${hhmm(recap.lastAt)}` : ''
  const phases0 = recap.phases?.length ? recap.phases : buildFallbackPhases(recap.turns)
  out.push(t.recapHead(shortId(id), span, phases0.length, recap.calls))
  out.push(BAR)

  if (!recap.turns.length) {
    out.push(t.recapEmpty)
    out.push('')
    out.push(`${dim}${t.recapHint}${off}`)
    return out.join('\n')
  }

  // 会话标题是宿主拿第一句截出来的；截断版当标题只会印成半句话，直接用原句。
  const first = recap.turns[0].text
  const goal = recap.title && !first.startsWith(recap.title) ? recap.title : first
  out.push(`${t.recapGoal}：${goal}`)
  out.push('')

  const phases = phases0
  out.push(`${t.recapPhases(phases.length)}`)
  phases.forEach((p, i) => {
    const prev = phases[i - 1]
    const span = p.at === p.from ? hhmm(p.at) : `${hhmm(p.at)}–${hhmm(p.from)}`
    out.push(`  ${i + 1}. ${t.recapPhaseMeta(span, p.n)}`)
    out.push(`     ${t.recapPhaseWhy(p.text)}`)
    if (prev) {
      const added = p.files.filter((f) => !prev.files.includes(f))
      const dropped = prev.files.filter((f) => !p.files.includes(f))
      if (added.length) out.push(`     ${dim}${t.recapNew(added.slice(0, 4).join('、') + (added.length > 4 ? ` 等 ${added.length} 个` : ''))}${off}`)
      // 「放开」只在前一阶段确实动过文件时才说，否则等于把整段文件清单复述一遍
      if (dropped.length && prev.files.length > added.length) out.push(`     ${dim}${t.recapDrop(dropped.slice(0, 4).join('、') + (dropped.length > 4 ? ` 等 ${dropped.length} 个` : ''))}${off}`)
    } else if (p.files.length) {
      out.push(`     ${dim}${t.recapNew(p.files.slice(0, 4).join('、') + (p.files.length > 4 ? ` 等 ${p.files.length} 个` : ''))}${off}`)
    }
  })
  out.push('')

  out.push(`${t.recapNow}`)
  const lastTurn = recap.turns[recap.turns.length - 1]
  out.push(`  ${t.recapLastMsg(`${hhmm(lastTurn.at)}「${lastTurn.text}」`)}`)
  if (recap.files.length) {
    out.push(`  ${recap.files.map((f) => `${f.path}（${f.hits}）`).join('、')}`)
  }
  out.push(`  ${t.recapFiles(new Set(recap.turns.flatMap((x) => x.writes)).size)}`)
  out.push('')

  out.push(`${t.recapNext}：`)
  t.recapQuestions.forEach((q, i) => out.push(`  ${i + 1}. ${q}`))
  out.push('')
  out.push(`${dim}${t.recapHint}${off}`)
  return out.join('\n')
}


/**
 * 五行阶梯：结束 → 归档 → 删除 → 关闭 DSH → 重启 DSH。
 *
 * 为什么不再只印一句结论（2026-12-04 用户指出）：只判「删除」时，结论句里
 * 「可以归档」在任何输入下都成立 —— 占着第一行却不携带信息。这里五个动作各一档，
 * 每一档都可能变，所以每一行都是读数。
 *
 * 同一串 blocker 会连续挡住好几行（归档被挡，删除必然也被挡）—— 第二行起写「同上」，
 * 不把同一句话印五遍。
 * @param {object[]} actions buildActions 的结果
 * @param {object} t 文案表
 * @param {{color?: boolean}} [opt]
 * @returns {string[]}
 */
export function renderLadder(actions, t, opt = {}) {
  if (!Array.isArray(actions) || actions.length === 0) return []
  const color = opt.color === true
  const red = color ? '\u001b[31m' : ''
  const yel = color ? '\u001b[33m' : ''
  const grn = color ? '\u001b[32m' : ''
  const dim = color ? '\u001b[2m' : ''
  const off = color ? '\u001b[0m' : ''

  // 全通时不铺五行 ✓ —— 五行全绿同样是「恒真常量」；结论句已经说了「五步全通」。
  if (actions.every((a) => a.state === 'ok')) return []

  const names = actions.map((a) => t[`action_${a.action}`] ?? a.action)
  const width = Math.max(...names.map((n) => dispWidth(n)))

  const out = [`${t.ladderTitle}：`]
  let lastBlockedId = null
  actions.forEach((a, i) => {
    const mark = a.state === 'blocked' ? `${red}✗${off}` : a.state === 'check' ? `${yel}!${off}` : `${grn}✓${off}`
    const pad = ' '.repeat(Math.max(0, width - dispWidth(names[i])))
    let reason = ''
    if (a.state === 'blocked') {
      const first = a.blockers[0]
      const key = first ? String(first.id ?? first.text) : null
      reason = key && key === lastBlockedId
        ? t.sameReason
        : a.blockers.length > 1
          ? `${brief(first?.text)}${dim}（共 ${a.blockers.length} 项）${off}`
          : brief(first?.text)
      lastBlockedId = key
    } else if (a.state === 'check') {
      reason = t.checkNote(a.checks.length)
      lastBlockedId = null
    } else {
      lastBlockedId = null
    }
    out.push(`  ${mark} ${names[i]}${pad}${reason ? `  ${dim}${reason}${off}` : ''}`.trimEnd())
  })
  return out
}

/**
 * @param {object} r collect 的结果
 * @param {object} t 文案表
 * @param {'stay-open'|'no-archive'|'no-delete'|'safe-all'|'no-exit'|'check-first'|'safe-exit'} level 结论级别
 * @param {string} verdictText 结论句
 * @param {{color?: boolean}} [opt]
 */
export function render(r, t, level, verdictText, opt = {}) {
  const color = opt.color === true
  const red = color ? '\u001b[31m' : ''
  const yel = color ? '\u001b[33m' : ''
  const grn = color ? '\u001b[32m' : ''
  const dim = color ? '\u001b[2m' : ''
  const off = color ? '\u001b[0m' : ''
  const out = []

  /** 「下一步」：字符串就是命令（语言无关）；`{textKey}` 则从字典取文案。 */
  const nextText = (n) => {
    if (!n) return null
    if (typeof n === 'string') return n
    if (typeof n === 'object' && n.textKey) return t[n.textKey] ?? null
    return null
  }

  const head = r.session ? `${t.title} · ${t.sessionLine(r.sessionInfo)}${r.sessionInfo.guessed ? ' ' + t.guessed : ''}` : t.title
  out.push(head)
  out.push(BAR)
  // 两个口径共用同一套渲染：session 的 stay-open / no-archive / no-delete / safe-all，
  // app 的 safe-exit / check-first / no-exit。别让新级别落到默认的「!」上。
  const good = level === 'safe-all' || level === 'safe-exit'
  const bad = level === 'stay-open' || level === 'no-archive' || level === 'no-delete' || level === 'no-exit'
  const mark = good ? grn + '✓' : bad ? red + '✗' : yel + '!'
  out.push(`${t.verdict}：${mark}${off} ${verdictText}`)
  out.push('')

  // 五行阶梯（2026-12-04）：结论句只答「最前面那道坎」，阶梯答「五个动作各能不能做」。
  const ladder = renderLadder(opt.actions, t, { color })
  if (ladder.length) {
    for (const line of ladder) out.push(line)
    out.push('')
  }

  // 会话读数放第二位：**只报数，不判断**（2026-11-30 用户定：收尾本身就是交接，
  // 工具不再回答「该不该交接」）。调用数 / 跨天 / 上下文 / 台账有无，都是读给人看的事实。
  if (r.session) {
    const v = r.handoff
    out.push(`${t.readout}：${dim}${v.note ?? ''}${off}`)
    if (v.cwdMismatch) out.push(`  ${dim}${t.cwdMismatch(v.cwdMismatch)}${off}`)
    out.push('')
  }

  const section = (title, items, symbol, tint) => {
    out.push(`${title}：${items.length}`)
    for (const it of items) {
      // 最左边是**固定项名**（仓库 / 临时文件 / 定时任务…），右边的细节每次跑都可能变。
      // 名字来自 id，不来自 text —— 否则同一项会因为状态不同而显示成两种名字。
      out.push(`  ${tint}${symbol}${off} ${withLabel(labelFor(it.id), it.text)}`)
      if (it.id === 'repo-dirty' && it.repo?.files?.length) {
        for (const f of it.repo.files.slice(0, 6)) out.push(`      ${dim}${f}${off}`)
        if (it.repo.files.length > 6) out.push(`      ${dim}…${off}`)
      }
      if (it.id === 'temp-files' && it.temp?.files?.length) {
        for (const f of it.temp.files.slice(0, 6)) {
          const rel = f.path.replace(it.temp.dir + '/', '').replace(it.temp.dir + '\\', '')
          // 「写了没跑过」在文件系统上没有可靠判据（atime 在 Windows 上常被关掉），
          // 所以这里只做**标注**，不做判断 —— 标出来让人自己确认，比假装查过好。
          const tag = SCRIPT_RE.test(f.path) ? `${dim} [脚本]${off}` : ''
          out.push(`      ${dim}${rel}  ${Math.round(f.size / 1024)} KB${off}${tag}`)
        }
        if (it.temp.files.length > 6) out.push(`      ${dim}…${off}`)
      }
      const nx = nextText(it.next)
      if (nx) out.push(`      ${dim}→ ${nx}${off}`)
    }
    out.push('')
  }

  if (r.must.length) section(t.must, r.must, '✗', red)
  if (r.glance.length) section(t.glance, r.glance, '!', yel)
  // `fine`（不用管）**不打印**（2026-12-02 用户定：没问题、没有动作的项就别占屏）。
  // 它仍留在 `--json` 里给机读；人读的输出只保留「要处理的」「要看一眼的」「没查的」。
  if (r.skipped.length) section(t.skipped, r.skipped, '·', dim)

  out.push(`${dim}${t.hint}${off}`)
  return out.join('\n')
}
