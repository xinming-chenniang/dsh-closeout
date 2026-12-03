/**
 * 收尾报告骨架（`--report`）。
 *
 * 和 `--handoff` 的分工：交接件是**写给下一个会话**的接力件；收尾报告是**本次收尾的对外结论**
 * （做了什么 / 当前状态 / 未决 / 回滚点）。两者共享同一批已知事实，但用途不同，不合并。
 *
 * 机器契约：报告**不参与** handoffs 台账，所以刻意**不写** `原会话：` 行 —— 否则下一个会话
 * 会把它当成一份交接件，与 `handoffs/README.md` 的对账规则打架。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fmtTime } from './render.mjs'
import { pkgVersion } from './version.mjs'
import { redact } from './redact.mjs'

const SYNC_SCRIPTS = ['dsh-sync.sh', 'dsh-sync.ps1']

/** 五步阶梯的动作名（与 render 的阶梯保持同一套中文）。 */
const ACTION_ZH = {
  stop: '结束会话',
  archive: '归档',
  delete: '删除',
  exit: '关闭 DSH',
  restart: '重启 DSH',
}

/** 找当前工作区的跨端同步器（只探测，不调用）。 */
export function findSyncScript(cwd) {
  for (const name of SYNC_SCRIPTS) {
    const p = join(cwd, 'tools', name)
    if (existsSync(p)) return { name, path: p }
  }
  return null
}

/**
 * @param {object} r collect 的结果
 * @param {{level: string, blockers?: any[]}} v conclude 的结果
 * @param {{task?: string, now?: number}} [opt]
 * @returns {string}
 */
export function buildReport(r, v, opt = {}) {
  const now = opt.now ?? Date.now()
  const s = r.sessionInfo
  const sync = findSyncScript(r.cwd)
  const lines = []

  lines.push(`# 收尾报告${opt.task ? ` · ${opt.task}` : ''}（${fmtTime(now).slice(0, 10)}）`)
  lines.push('')
  lines.push(`> 生成：dsh-closeout v${pkgVersion()} · ${fmtTime(now)}（本地时间）`)
  lines.push(`> 工作目录：${r.cwd}${s?.id ? ` · 会话：${s.id}` : ''}`)
  if (s?.calls !== undefined) {
    lines.push(`> 会话：${s.calls} 次调用 / 跨 ${s.span} 天${s.maxTotalTokens ? ` / 上下文 ${Math.round(s.maxTotalTokens / 1000)}k` : ''} / 末次 ${fmtTime(s.last)}`)
  }
  lines.push('')

  lines.push('## 结论')
  lines.push('')
  if (Array.isArray(opt.actions) && opt.actions.length) {
    // 五步阶梯（2026-12-04）：报告与终端必须同一套口径，否则"说一套写一套"。
    for (const a of opt.actions) {
      const mark = a.state === 'blocked' ? '✗' : a.state === 'check' ? '!' : '✓'
      const name = ACTION_ZH[a.action] ?? a.action
      const why = a.state === 'blocked'
        ? ` —— ${String(a.blockers[0]?.text ?? '').slice(0, 60)}`
        : a.state === 'check' ? ` —— 顺手看一眼 ${a.checks.length} 项` : ''
      lines.push(`- ${mark} ${name}${why}`)
    }
  } else {
    const k = v.kinds ?? { stay: v.blockers ?? 0, archive: 0, disk: 0 }
    lines.push(
      v.level === 'stay-open'
        ? `- 先别结束 —— ${k.stay} 件事必须回到本会话才能办（见「必须处理」）`
        : v.level === 'no-archive'
          ? `- 可以结束；先别归档 —— ${k.archive} 件事将来要回来处理（见「必须处理」）`
          : v.level === 'no-delete'
            ? `- 可以归档；先别删 —— ${k.disk} 件东西只活在磁盘上（见「当前状态」）`
            : '- 可以结束、归档、删除',
    )
  }
  lines.push('')

  lines.push('## 做了什么')
  lines.push('')
  lines.push('（3–6 条，一行一条，带证据：命令 + 实际输出。**这一节只能由会话自己填** —— 工具不知道你干了什么。）')
  lines.push('')
  lines.push('- ')
  lines.push('')

  lines.push('## 当前状态（可复跑验证）')
  lines.push('')
  lines.push('| 项 | 结果 | 怎么复核 |')
  lines.push('|---|---|---|')
  for (const repo of r.repos) {
    const state = repo.dirty
      ? `未提交 ${repo.staged + repo.modified + repo.untracked}（暂存 ${repo.staged} / 修改 ${repo.modified} / 未跟踪 ${repo.untracked}）`
      : '干净'
    const syncState = !repo.upstream ? '无上游' : `领先 ${repo.ahead ?? 0} / 落后 ${repo.behind ?? 0}`
    lines.push(`| 仓库 ${repo.dir} | ${state}；${syncState} | \`git -C "${repo.dir}" status --porcelain\` |`)
  }
  for (const t of r.temp) {
    // 同上（handoff.mjs）：`total` = 本会话写的总数，`files` 只是明细前 12 个。
    const mine = t.total ?? (t.files?.length ?? 0)
    const other = t.otherTotal ?? 0
    const state = mine === 0
      ? `本会话没有写文件${other ? `（同窗口另有 ${other} 个是别的会话写的）` : ''}`
      : `本会话写了 ${mine} 个文件${other ? `（同窗口另有 ${other} 个是别的会话写的）` : ''}`
    lines.push(`| 临时目录 ${t.dir} | ${state} | \`closeout --temp "${t.dir}" --json\`（看 files / total / otherTotal） |`)
  }
  lines.push('')
  lines.push('（已验证 / 未验证分开写；上面每条命令都要能直接复制跑。）')
  lines.push('')

  lines.push('## 未决 / 下一步')
  lines.push('')
  if (r.must.length) {
    for (const m of r.must) lines.push(`- [ ] ${m.text}${m.next ? `（${m.next}）` : ''}`)
  } else {
    lines.push('- （无必须处理项）')
  }
  lines.push('')

  lines.push('## 收尾·同步（可选）')
  lines.push('')
  if (sync) {
    lines.push(`- 检测到同步器 \`${sync.name}\`：先 \`status\` 再按需 \`push\`（家机默认只 commit 不 push）`)
    lines.push(`- \`${sync.path} status\` / \`${sync.path} push\``)
  } else {
    lines.push('- 未检测到工作区的跨端同步器（`tools/dsh-sync.*`）；同步按该工作区自己的纪律。')
  }
  lines.push('')

  lines.push('## 回滚点')
  lines.push('')
  lines.push('（改了哪些东西、怎么退回；没有就写"无"。）')
  lines.push('')
  return redact(lines.join('\n') + '\n', { workspaceRoot: opt.workspaceRoot })
}
