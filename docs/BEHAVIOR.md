# 行为契约（带证据版）

> **这份文件要解决的是「我不记得它怎么工作了」。**
> 工具自己也能回答：`closeout --explain`（下面第 0 节就是它的输出）。
> 本文件比 `--explain` 多一层：**每条判据对应哪段代码、用什么命令能复跑出证据**。

## 0. 先看工具自述

```bash
$ closeout --explain --zh
closeout 0.9.0 —— 行为自述（--explain）

它是什么
  只读判定器。跑一次，回答两件事之一：「这个会话能不能归档 / 删除」（默认口径），
  或者「整个 DSH 能不能退出」（closeout app）。
...
```

自述里覆盖了：数据从哪来、判定顺序、每条判据的覆盖开关、它故意不做什么。
**如果自述和本文不一致，以自述为准**（它读的是代码里的实际默认值），然后改本文。

## 1. 检查项 → 代码 → 复跑证据

> **为什么没有「该不该交接」这一行了**：2026-11-30 用户定「收尾本身就是交接」，四条判据
> （300 次 / 末尾未收口 / goal blocked / 跨天）退役，代码在 v0.9.0 删净；会话长度只当读数。

| 判据 | 代码位置 | 复跑（在仓库根） | 期望 |
|---|---|---|---|
| 脏仓 / 未跟踪 / 未推 | `lib/git.mjs#gitStatus` + `lib/checks.mjs#touchedByCalls` | `git status --porcelain` 对照输出；`closeout --json \| grep touchedBySession` | 修改/未跟踪分开计数；**只把本会话工具调用碰过的仓算 blocker**，其余写明「不计入」 |
| 本会话碰过哪些路径 | `lib/session.mjs#collectCallRefs` | `closeout --json \| grep -c '"tool/call"'`（读了才能判） | 只读 `tool/call.data.arguments`；write/edit 的 file_path + pwsh 里带写 cmdlet 的绝对路径；不收 `>`（只读查询会误判） |
| 临时目录「刚写出来」的文件 | `lib/files.mjs#listRecentFiles` + `lib/checks.mjs` 归属过滤 | `closeout --temp . --json` | 窗口 = 本会话起点（**最早一条 `turn/start`**；显式 `--hours N` 才改成固定小时窗）；归属 = 本会话工具调用写过的路径；数量是**本会话写的总数**，明细只列 12 个 |
| 会话读数（**不判**） | `lib/session.mjs#readSession` + `lib/checks.mjs` | `closeout --json \| grep -A6 sessionInfo` | 只有 calls / span / maxTotalTokens 等读数；**没有** needed / reasons 字段（v0.9.0 起判据已删） |
| 交接件台账 | `lib/session.mjs#readHandoffs` | `ls ~/.dsh/handoffs` | 认 `原会话：` 行；非单会话收口跳过；只印成「会话读数」 |
| 结论五步 | `lib/checks.mjs#conclude`（会话轴四档）+ `lib/matrix.mjs#buildActions/verdictOf`（拼五行） | `closeout --json \| grep -E 'verdict\|actions'` | 会话轴 `stay-open` / `no-archive` / `no-delete`；应用轴 `no-exit` / `no-restart`；全通 `safe-all`（v0.10.0 起 `safe` 改名 `safe-all`）。两轴互不级联 |
| 定时任务绑会话 | `lib/schedules.mjs#activeSchedules/sessionBoundSchedules` + `lib/checks.mjs` 第 6 项 | `closeout --json \| grep -A4 schedules` | 只读 `~/.dsh/storages/schedule.json` 的元数据；`target.kind === "session"` 的 active 任务 → **必须处理**（`kind: stay`，拦「结束会话」）；读不到任务库 → `skipped`（`schedule-unreadable`） |
| 本机门 | `lib/checks.mjs#localGates` | `closeout --local D:\dsh` | 没有那三个脚本时进 `skipped`（明说没查） |
| 宿主内存态 | 代码里没有对应读取（刻意） | `closeout --json \| grep host-memory` | 永远进 `skipped`（`host-memory`）：后台 jobs / 终端 / 挂起的审批只在宿主进程里 —— **读不到 ≠ 没问题** |

## 2. 一次真实运行（2026-10-24 的记录；输出格式已随 v0.9.0 改成「会话读数」）

```bash
$ closeout --zh --repo . --hours 6
收口 —— 关会话之前的体检 · 会话 77edff2f · 416 次调用 · 跨 1 天 · 上下文 569k · 末次 2026-10-24 04:47
────────────────────────────────────────────
结论：✗ 可以归档；先别删 —— 还有 1 件东西只活在磁盘上

能到哪一步（越往下越重）：
  ✓ 结束会话
  ✓ 归档
  ✗ 删除      D:/work/api → 1 已修改…（共 1 项）
  ! 关闭 DSH  顺手看一眼 2 项
  ✓ 重启 DSH

会话读数：台账没有本会话交接件

必须处理：1
  ✗ [仓库] D:/work/api → 1 已修改（按 v0.9.0 口径换成一个真实 blocker 示意）


没查的（不等于没问题）：2
  · [临时文件] 没有 --temp，当前目录下也没有 tmp/，这项没查
  · [本机门] 本机侧的门（规则锁 / 根级登记 / 规则审计）没启用：加 --local <工作区> 才会查
```

读法：**结论在第一行之后**；`必须处理` 是 blocker；`没查的` 不是通过——这是它专门留的假阴性出口。

## 3. 覆盖开关（每条判据都有）

| 想改 | 用 |
|---|---|
| ~~调用数阈值 300~~ | v0.9.0 删除：判据退役，传了会报 `unknown argument` |
| ~~上下文阈值~~ | 同上 |
| 「刚写出来」窗口默认 = 本段会话起点 | `--hours N`（强制固定小时窗） |
| 查哪些仓库 / 临时目录 | `--repo D --temp D`（可重复） |
| 台账目录 | `--handoffs DIR` |
| 额外跑工作区的门 | `--local DIR` |
| 机读 / 严格退出码 | `--json` / `--strict` |

## 4. 一致性怎么验（改代码之后必跑）

```bash
node --test test/closeout.test.mjs      # 58 个用例，覆盖读数边界与 CLI
closeout --explain --zh                 # 自述里的默认值应与 --help 和代码一致
closeout --json | jq '.verdict, .sessionInfo.calls'   # 真实数据不含错误
```

`--explain` 的默认值直接来自 `parseArgs` 的初始对象，所以**改了默认值而忘了改自述**会被第 2 条命令暴露出来。

## 5. 它不做什么（防误用）

不提交、不推送、不删除、不重启、不改文件（除非显式 `--handoff` / `--report-out`）。
`closeout app` 也不杀进程、不改 profile，只报告。
