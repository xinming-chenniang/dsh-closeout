/**
 * 定时任务体检：找出仍「绑在会话上」的 active 任务。
 *
 * 判据（用户 2026-11-28 定，2026-12-01 因一次手册复核被重新提醒）：
 * **自动化任务永远与会话解绑** —— `target` 用 `new_once`（同一专用会话）或 `new`（每期新会话），
 * 不用 `this_session`。绑在会话上时：① 会话归档/关闭后任务跟着断；② 投递会打断正在聊的会话。
 *
 * 只读 `~/.dsh/storages/schedule.json` 的元数据（id / title / status / target），不读任务正文。
 * 存储形如 `{ unit, global, tables: { tasks: { <id>: { record } } } }`；也兼容 `{ items: [...] }`。
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 定时任务库的默认位置：`$DSH_HOME/storages/schedule.json`（默认 `~/.dsh`）。 */
export function defaultScheduleFile(dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')) {
  return join(dshHome, 'storages', 'schedule.json')
}

/**
 * 读任务库。失败时**说清哪种失败**（缺文件 / 解析不了），调用方据此写 skipped，
 * 不能把「读不到」当成「没问题」。
 * @param {string} file
 * @returns {{ok: boolean, file: string, items: object[], reason?: string, error?: string}}
 */
export function readSchedules(file) {
  if (!existsSync(file)) return { ok: false, file, items: [], reason: 'missing' }
  let raw
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    return { ok: false, file, items: [], reason: 'parse', error: String((e && e.message) || e) }
  }
  const items = extractRecords(raw)
  return { ok: true, file, items }
}

/**
 * 从三种可能的形状里取出任务记录数组，并把**状态信息合并回来**。
 *
 * 实测（2026-12-01，DSH 桌面版 `storages/schedule.json`）：每条形如
 *   `{ record: { id, kind, title, prompt, rrule, scheduledAt }, status, target, updatedAt, lastDelivery }
 * —— `status` / `target` 在**外层 entry**，不在 `record` 里。只取 `record` 会得到
 * 「22 条任务、0 条 active」这种假阴性（本次就踩了一次）。
 */
export function extractRecords(raw) {
  if (!raw || typeof raw !== 'object') return []
  if (Array.isArray(raw)) return raw.filter(Boolean)
  if (Array.isArray(raw.items)) return raw.items.filter(Boolean)
  const tasks = raw.tables && raw.tables.tasks
  if (tasks && typeof tasks === 'object') {
    return Object.values(tasks)
      .map((t) => {
        if (!t || typeof t !== 'object') return null
        // 有 record 就用它当主体，但 status / target 等以 entry 为准（entry 才是权威）
        const base = t.record && typeof t.record === 'object' ? t.record : t
        return { ...base, status: t.status ?? base.status, target: t.target ?? base.target, updatedAt: t.updatedAt ?? base.updatedAt }
      })
      .filter(Boolean)
  }
  return []
}

/** active 任务。 */
export function activeSchedules(items) {
  return (items || []).filter((s) => s && s.status === 'active')
}

/**
 * 绑在会话上的 active 任务 —— 就是这次要报的东西。
 * 一次性任务（status 结束）不报：已经跑完，改它没有意义。
 * @param {object[]} items
 * @returns {object[]}
 */
export function sessionBoundSchedules(items) {
  return activeSchedules(items).filter((s) => s.target && s.target.kind === 'session')
}

/** 一句话概述：`标题（session-xxxx）`，标题缺就退回 id。 */
export function describeSchedule(s) {
  const title = (s && s.title) || (s && s.id) || '?'
  const sid = s && s.target && s.target.sessionId ? String(s.target.sessionId) : ''
  return sid ? `${title}（${sid.replace(/^session-/, '').slice(0, 8)}）` : title
}
