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
    nextTemp: 'move what is worth keeping into the project, delete the rest on purpose (files marked [script]: confirm you actually ran them)',
    cwdMismatch: (d) => `note: this session records ${d}, not the current directory — its counts may not apply here`,
    hint: 'Three gates, in order: stop → archive → delete. A blocker on an earlier step blocks the later ones too.',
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
    nextTemp: '值得留的移进项目目录或归档区，一次性的明确删掉（标了 [脚本] 的，确认跑过没）',
    cwdMismatch: (d) => `注意：这个会话记录的目录是 ${d}，不是当前目录 —— 它的计数未必适用于这里`,
    hint: '门槛按动作分三段：结束 → 归档 → 删除，越往后越不可逆；前一段没清，后一段也一并挡住。',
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
