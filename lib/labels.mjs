/**
 * 检查项的**固定名字**（清单最左边那一列）。
 *
 * 为什么要有这一层：每一项的 `text` 里写着对象和细节（路径、个数、状态），
 * 那些东西每次跑都会变 —— 同一个仓今天「干净」、明天「4 已修改」，同一个临时目录
 * 今天「没有新文件」、明天「写了 3 个文件」。只看 text，清单左侧永远是飘的，
 * 读的人分不清「这是同一项吗」。
 *
 * 所以：**名字按 id 定死**，状态变化只体现在名字右边。一个 id 一个名字，
 * 同一项在「必须处理 / 顺手看一眼 / 不用管 / 没查的」四个分组里名字都一样。
 *
 * 加新检查项时**必须**在这里给 id 一个名字（`test/closeout.test.mjs` 会拦住漏网的）：
 * 名字缺失的行会退回 `其他`，那等于这一列又飘了。
 */

/** 精确 id → 名字。前缀匹配（`repo-*` 等）在下面按段兜底。 */
const EXACT = {
  'host-memory': '宿主内存态',
  'app-hoststate': '宿主内存态',
  'app-proc': '运行实例',
  'app-restart': '重启状态',
  'app-restart-last': '重启状态',
}

/** 第一段（id 里第一个 `-` 之前）→ 名字。 */
const BY_SEGMENT = {
  repo: '仓库',
  temp: '临时文件',
  handoff: '交接件',
  session: '会话',
  local: '本机门',
  schedule: '定时任务',
  app: '应用',
}

/** 前两段 → 名字（比 BY_SEGMENT 更具体，先匹配）。 */
const BY_TWO_SEGMENTS = {
  'app-proc': '运行实例',
  'app-restart': '重启状态',
  'app-sessions': '会话库',
  'app-profile': 'profile',
}

/**
 * 取一项的固定名字。
 * @param {string|undefined|null} id 检查项 id（`repo-dirty` 这种）
 * @returns {string|null} 没有 id 时返回 null（不硬塞「其他」）
 */
export function labelFor(id) {
  const key = String(id ?? '').trim()
  if (!key) return null
  if (EXACT[key]) return EXACT[key]
  const segs = key.split('-')
  const two = segs.slice(0, 2).join('-')
  if (BY_TWO_SEGMENTS[two]) return BY_TWO_SEGMENTS[two]
  return BY_SEGMENT[segs[0]] ?? null
}

/**
 * 清单里的一行：`[名字] 细节`。名字缺失就原样返回 text（不编一个名字）。
 *
 * text 自己以名字开头时（`定时任务：15 条 active…`）把重复的那截切掉 ——
 * 否则会印成 `[定时任务] 定时任务：…`。切掉后仍然保留方括号那一列。
 * @param {string|null} label
 * @param {string} text
 */
export function withLabel(label, text) {
  let s = String(text ?? '')
  if (!label) return s
  if (s.startsWith(`${label}：`)) s = s.slice(label.length + 1)
  else if (s.startsWith(label)) s = s.slice(label.length).replace(/^[:：\s]+/, '')
  return `[${label}] ${s}`
}
