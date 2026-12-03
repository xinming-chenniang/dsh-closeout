/**
 * 五步阶梯：结束 → 归档 → 删除 → 关闭 DSH → 重启 DSH。
 *
 * 为什么不是一条线（2026-12-04 用户定）：它们**分属两根轴**。
 *   会话轴（stop / archive / delete）：这些数据以后还用不用得上；
 *   应用轴（exit / restart）：现在关掉会打断什么、关了还能不能起来。
 * 轴与轴之间互不级联 —— 脏仓不该拦住关闭应用，删一个会话也不该拦住重启。
 * 轴内逐级累加：前一步不做，后一步本来也用不上。
 *
 * 每行三种状态：
 *   ok      —— 没有 blocker（顺手看一眼也没有）
 *   check   —— 没有 blocker，但这一轴上有「顺手看一眼」
 *   blocked —— 有 blocker
 */

export const ACTIONS = ['stop', 'archive', 'delete', 'exit', 'restart']

/** 每个动作被哪些 kind 挡住（kind 由采集层打在 must / glance 项上）。 */
const GATES = {
  stop: ['stay'],
  archive: ['stay', 'archive'],
  delete: ['stay', 'archive', 'disk'],
  exit: ['exit'],
  restart: ['exit', 'restart'],
}

/** 动作 → 被挡住时的结论级别（`verdict` 字段用）。 */
const LEVEL = {
  stop: 'stay-open',
  archive: 'no-archive',
  delete: 'no-delete',
  exit: 'no-exit',
  restart: 'no-restart',
}

/** 没标 kind 的按 disk 算：宁可按更靠前的那道门槛拦，也不当成「可以结束」。 */
const kindOf = (x) => (x.kind === 'stay' || x.kind === 'archive' || x.kind === 'exit' || x.kind === 'restart' ? x.kind : 'disk')

/**
 * 用两根轴的采集结果算五行。
 * @param {object|null} rSession collect() 的结果（会话轴）
 * @param {object|null} rApp collectApp() 的结果（应用轴；没采集就传 null）
 * @returns {{action: string, level: string, state: 'ok'|'check'|'blocked', blockers: object[], checks: object[]}[]}
 */
export function buildActions(rSession, rApp) {
  const must = [...(rSession?.must ?? []), ...(rApp?.must ?? [])]
  const looks = [...(rSession?.glance ?? []), ...(rApp?.glance ?? [])]
  return ACTIONS.map((action) => {
    const gates = GATES[action]
    const blockers = must.filter((m) => gates.includes(kindOf(m)))
    const checks = looks.filter((m) => gates.includes(kindOf(m)))
    const state = blockers.length ? 'blocked' : checks.length ? 'check' : 'ok'
    return { action, level: LEVEL[action], state, blockers, checks }
  })
}

/**
 * 第一个被挡住的动作 → `verdict`；全通 → `safe-all`。
 * `check` 不改结论（它只是提醒），和原来 glance 不影响结论的口径一致。
 * @param {object[]} actions buildActions 的结果
 */
export function verdictOf(actions) {
  const hit = (actions ?? []).find((a) => a.state === 'blocked')
  return hit ? hit.level : 'safe-all'
}
