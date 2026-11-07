# BLOCKED RECORD — Slice 8 候选：Case 服务状态暂停 / 恢复（`PauseCase` / `ResumeCase`）

**状态**：`SLICE 8 SPECIFY BLOCKED — NEEDS UPSTREAM DECISION`
**记录日期**：2026-11-07（第二轮定向 Clarify 修订）
**Docs baseline**：`Docs/V1产品需求.md` v3.7、`Docs/V1技术设计.md` v3.12（2026-11-06）
**Repo baseline**：`origin/main` = `ee9d07e059566884e0329fb0eb4a4ab9dbf8ea83`
**文件性质**：**本文件不是 Spec，也不是 Plan。** 它记录一个候选为什么**不能**被冻结，以及解冻它需要哪些上游决定。目录以 `_` 开头，Spec Governance 明确跳过，因此它不占用 `008` 编号，也不构成任何 feature artifact。

> **本文件取代**：上一轮 `specs/008-case-pause-resume/spec.md`（已 FROZEN 的初版）。该初版的核心判断与 `Docs/V1技术设计.md` §6.6 冲突，现**整体撤回**，不得作为 Plan AI 2 的输入。

---

## 0. 结论摘要

1. 上一轮把 `PauseCase` / `ResumeCase` 判定为「只依赖 Slice 2、不需要 Plan / Safety / Policy / Schedule」——**该判定错误**。§6.6 的必需条件与关键副作用**明文**包含这些对象。
2. 本轮逐项核对后：`ResumeCase` 存在**无法由现有正式文档解决的语义缺口**（恢复目标状态 `OPEN` / `WAITING` 无判定函数；「`Safety` / `Policy` 重新有效」无载体与判定合同）。
3. `PauseCase` 单独交付会制造**无法恢复的产品状态**（没有 `ResumeCase` 就没有任何合法出口），且其关键副作用需要 Phase 4 的 Plan + Schedule。因此 Option B（缩窄为 Pause only）不成立。
4. 结论取 **Option C**：Pause / Resume 当前不适合作为 Slice 8。重新做候选分析后，**没有任何候选满足冻结条件**（见 §5）。
5. 本轮**不产出 Slice 8**。`008` 编号保持未占用。

---

## 1. 上一轮冻结结论的撤回清单

| # | 上一轮的说法 | 正式 Docs 原文 | 判定 |
|---|---|---|---|
| R-1 | 「`ResumeCase` 的 `Plan` / `Policy` 谓词当前是 vacuous，对象不存在时不构成拒绝理由」 | §6.6：`PAUSED → ResumeCase` 的**必需条件**是「primary、授权、Safety、Policy、Plan **均重新有效**」 | **撤回**。把未定义谓词读成"恒真"是替产品作决定；`AGENTS.md` §3 要求未解决歧义按 BLOCKER 处理，不是按"通过"处理 |
| R-2 | 「`PauseCase` 的关键副作用是前向义务，现在不实现也不影响本 Slice 成立」 | §6.6：`PauseCase` 的**关键副作用**是「暂停普通未来 schedule」；§6.7：Schedule 与对应业务写入必须在**同一 PostgreSQL transaction** | **撤回**。副作用是命令定义的一部分，不是可选增强 |
| R-3 | 「`Resume` 恢复为 `OPEN`（`WAITING` 不可达）即可」 | §6.6 目标状态写作 `OPEN/WAITING` | **撤回**。以"不可达"为由裁剪目标状态集合＝擅自简化，正是本轮明令禁止的做法 |
| R-4 | 「Semantic Blockers: NONE；Open Questions: 0」 | — | **撤回**。至少存在 §3 的恢复目标歧义与 §2 的谓词合同缺口 |

---

## 2. Q1 — `ResumeCase` 的真实 Implement Dependencies

核对方式：`git grep` 于 `origin/main` 与 `origin/feat/002-case-core` 的 `db/ apps/ packages/`，并对照 §7.2 / §7.3 / §7.7 / §7.7A / §12 / §24 的模型定义。

| 前置条件（§6.6 原文） | Docs 是否给出对象模型 | 真实 runtime 是否存在 | 判定合同是否充分 | 分类 |
|---|---|---|---|---|
| **primary** | 是（`cases.is_primary`） | 存在（`d3c729b` 分支，未合并） | 充分（§5 不变量 19） | 程序性（等 Slice 2） |
| **授权** | 是（§9 `authorize()`） | 存在（`origin/main`） | 充分 | 可执行 |
| **Safety 重新有效** | **部分**：§7.7 只列出 `risk_events` / `referrals` / `support_resources` 表名，**没有** Safety State 对象、没有"有效性"定义、没有解除者 | **不存在**（无 `safety_states` / `risk_events`） | **不充分**：无法确定该条件是「`cases.status <> SAFETY_HOLD`」还是「独立 Safety State 对象有效性」 | **语义缺口** |
| **Policy 重新有效** | **否**：`Policy` 在 Docs 中至少指三种不同东西——§12 `Domain Policy`（TS 策略层）、`scene_package_version`、§7.7A `compliance_feature_policies`。§6.6 未指明是哪一个，也未定义"有效" | **三者均不存在** | **不充分**：连主体对象都无法确定 | **语义缺口** |
| **Plan 重新有效** | **部分**：§7.3 给出 `plan_versions.status = DRAFT / PENDING_CONFIRMATION / ACTIVE / SUPERSEDED / PAUSED`，可推测"有效"≈ `ACTIVE` | **不存在**（无 `plan_versions`） | **部分不充分**：未定义"当前 Plan"如何选取，也未定义"没有 Plan 时该条件成立与否" | 主体为**程序性**（等 Phase 4），但含一处语义缺口 |
| **恢复目标 `OPEN` / `WAITING`** | **否** | **不存在**（见 §3） | **不充分** | **语义缺口** |

**结论**：`ResumeCase` **不是**「只有 Slice 2 一个程序性阻断」。它是**程序性阻断（Plan / Slice 2）+ 语义阻断（Safety 载体、Policy 主体、恢复目标函数）叠加**。因此不得写成 `Semantic Blockers: NONE`。

---

## 3. Q2 — `Resume` 到 `OPEN` 还是 `WAITING`

### 3.1 正式文档的全部相关表述（已穷举核对）

| 出处 | 原文 | 是否给出判定函数 |
|---|---|---|
| §6.6 第 1 行 | `OPEN -- WaitForInformation（必要 blocker 非空）--> WAITING` | 给出**进入** WAITING 的条件，依赖 "blocker" |
| §6.6 第 2 行 | `WAITING -- ResumeAfterInformation（blocker 实际清除）--> OPEN` | 给出**离开** WAITING 的条件，同样依赖 "blocker" |
| §6.6 第 4 行 | `PAUSED -- ResumeCase --> OPEN/WAITING` | **未给函数**：只说目标集合，不说如何二选一 |
| §6.7 统一规则 | 「WAITING 保存原 phase；恢复后回到原 phase」 | 只约束 **phase**，不约束 **status** |
| §23 | 列出 `WaitForInformation` 命令，但**无** `blockers` 数据对象 | 无 |
| §28.3 | Case 端点清单中**没有** `WaitForInformation` / `waiting-for-information` | 无 |
| §7.2 | Case 表组只列 `cases` / `case_events` / `dialogue_messages` / `assertions` / `observations` / `problem_formulations` / `scene_node_states` / `scene_artifacts` | **无 blocker 对象** |
| §12.7 | `PolicyResult.blockers: string[]` | 这是**策略求值的瞬时返回**，不是持久化的 Case blocker 集合 |
| §28.11 U04 | 「status/phase/current node/**blockers**」 | 说明 blocker 要**展示**，未说明如何**存储/判定** |
| 产品 §22.1 | 「等待什么」是用户可见信息 | 同上，只要求展示 |

### 3.2 数据模型侧的事实

`cases`（`002_case_core.sql`）只有 **9 列**，`status` 是**单一值**：

```text
id, family_id, created_by_person_id, status, phase, is_primary, version, created_at, updated_at
```

- **不存在**任何 `previous_status` / `status_before_pause` / `waiting_for` 载体。
- `case_events` 只是追加历史，不是"当前该恢复到哪"的可查询事实源。
- 全仓库 `git grep` 于 `db/ apps/ packages/`：`blockers`、`waiting_for`、`required_information` **零命中**。

### 3.3 三种可能读法都无法从现有文档唯一确定

| 读法 | 需要的依据 | 现状 |
|---|---|---|
| (a) 恒为 `OPEN` | 需要文档明写"恢复即回到服务中" | **无此明文**；§6.6 反而写了 `OPEN/WAITING` |
| (b) 恢复到暂停前的状态 | 需要 prior-status 载体 + "两者都允许暂停"的映射规则 | **无载体、无规则**；新增 `previous_status` 属本轮明令禁止 |
| (c) 恢复时重新评估 "必要 blocker"，非空则 `WAITING` | 需要 blocker 的**对象模型 + 产生者 + 判定合同** | **三者全无**：§7.2 无对象、§28.3 无端点、§23 无命令可产生 blocker 集合 |

**结论**：

```text
NEEDS UPSTREAM DECISION — D-1
一个 PAUSED Case 在 ResumeCase 后回到 OPEN 还是 WAITING，由什么事实决定？
该事实由谁、在什么时候、通过哪个命令产生与清除？
```

在该决定作出前，`ResumeCase` 的目标状态无法冻结。把 `OPEN/WAITING` 写成 `OPEN` 属于**擅自简化**，本轮明确禁止。

---

## 4. Q3 — `PauseCase` 与 Schedule 的关系

### 4.1 正式合同的原文约束

| 出处 | 约束 |
|---|---|
| §6.6 `PauseCase` 行 | 关键副作用：「**暂停普通未来 schedule**」 |
| §6.7 统一规则 | 「Phase 变化、对应业务写入、**Follow-up Schedule** 与需要立即创建的 pg-boss job，通过 Drizzle transaction + pg-boss adapter 位于**同一 PostgreSQL transaction**」 |
| §24 | `case_followup_schedules` 的关键字段含 `plan_version_id`、`status`、`cancelled_at`；它表示「当前业务上未来应该发生的跟踪」 |
| §29.4（同族命令的既有处理） | `SwitchPrimaryCase` 在**同一事务**内「旧主线未来普通 Schedule 取消」 |
| §38 | Phase 1 列「Case Status / Phase」；Phase 4 才列 Follow-up Schedule / pg-boss / Notification |

### 4.2 判定

- `case_followup_schedules.plan_version_id` 说明：**Schedule 依附于 Plan Version**。没有 Plan 就没有 Schedule。
- 因此 §6.6 的「暂停普通未来 schedule」**在 Phase 4 之前不可执行**，且它的完整语义需要 Plan + Schedule 两个未来对象。
- 一个**不**暂停任何 schedule 的 `PauseCase`，只完成了命令的「状态跃迁」部分，**没有**完成 §6.6 定义的关键副作用。

**两种情形的准确归属**：

| 情形 | 归属 | 说明 |
|---|---|---|
| **Case A**：把「状态 = PAUSED」当作独立可交付事实，Schedule 抑制作为 Late E2E | 技术上可讨论 | 但此时交付的**不是** §6.6 的完整 `PauseCase`；Spec 必须明写「本 Slice 不满足 V1-C18 全量」，且**不得**声称已实现暂停语义 |
| **Case B**：`PauseCase` 作为完整命令，其 transaction 必须同时处理已存在的 Schedule | **Implement Gate 包含 Phase 4** | 与 §6.6 + §6.7 的字面合同一致 |

**本轮的判定**：若 `PauseCase` 要作为**完整命令**冻结，必须取 **Case B** —— Schedule runtime（含 Plan）是 Implement Gate 的一部分，不是 Late E2E。
取 Case A 也不是"免费"的：它把命令降级为一个只有状态位的半成品，并且由于没有 `ResumeCase`，会把 Case 永久钉在 `PAUSED`。

---

## 5. Option 判定与候选再分析

### 5.1 三个选项的逐条判定

| 选项 | 判定条件 | 结果 |
|---|---|---|
| **A — 保留 Pause + Resume** | 两条命令的业务语义已完整冻结 | **不成立**：`Resume` 的目标状态函数未定（D-1）、`Safety` 载体未定（D-2）、`Policy` 主体未定（D-3） |
| **B — 缩窄为 Pause only** | ① 独立真实业务价值 ② 不需要发明未来对象 ③ Schedule 缺失可作 Late E2E ④ **不制造无法恢复的错误产品状态** | **不成立**：条件 ④ 直接被违反——没有 `ResumeCase`，任何被暂停的 Case 都无合法出口；条件 ③ 亦不成立（见 §4.2 Case B） |
| **C — 当前 Pause / Resume 不适合作为 Slice 8** | A、B 均不成立 | **成立** |

### 5.2 回到候选分析：本轮是否存在可冻结的候选

| 候选能力 | 上游状态 | 阻断判定 |
|---|---|---|
| `PauseCase` / `ResumeCase` | §28.3 端点已冻结、§6.6 转换已冻结 | **BLOCKED** — 语义（D-1/D-2/D-3）+ 程序性（Slice 2、Phase 4 Plan/Schedule） |
| Problem Formulation 核心 | V1-C04、§28.3 只有 `confirm` / `dispute` / `corrections`，**无创建入口** | **BLOCKED** — 语义（生产者未定）+ 程序性（Slice 3 无 runtime） |
| Safety State 核心 | V1-C25、§27、§38 Phase 1 | **BLOCKED** — 语义（触发规则内容、解除者角色、支持内容三者皆无；§28 无端点） |
| Statement / Observation / Fact / Hypothesis | V1-C02/C03 | **已有 owner**（`specs/003-evidence-core`），不是新 Slice |
| Case Participant | V1-C20/§10 | **已有 owner**（`specs/004-case-participant-core`），不是新 Slice |
| `Compliance feature policy`（§7.7A） | §27B 定义 `evaluateCompliance()` | **BLOCKED** — 唯一可被它 gate 的现有功能是 Slice 1 已自带的未成年人同意；为它再建一层＝第二套门禁，且 `REQUIRE_AI_DISCLOSURE` 等判定在没有 AI 功能时无调用方 → 空壳 |
| `CloseCase` / Outcome / Referral | §6.6、§2.13 | **BLOCKED** — Phase 5；「对应 Closure 合同满足」「有权角色」未定义 |
| Follow-up Schedule / Notification / pg-boss | §24—§26 | **BLOCKED** — Phase 4 本身，且依赖 Plan |
| Data rights（查看 / 更正 / 导出 / 删除） | V1-C31/C33 | **BLOCKED** — Phase 5，且要跨尚未存在的对象 |
| `service state`（U01「服务开放状态」） | 仅 §28.11 表格中一个词组 | **BLOCKED** — 无对象、无端点、无合同；实现它＝自创产品能力 |

**结论**：当前**没有任何** Phase 1 能力可以合法冻结为 Slice 8。这不是「Slice 8 太难」，而是：Phase 1 里所有**尚未被 001—007 拥有**的能力，要么其对象模型尚未在 Docs 中闭合，要么其关键副作用依赖 Phase 4/5 且被 Docs 定义为命令本体的一部分。

---

## 6. NEEDS UPSTREAM DECISION 清单

以下决定**必须由上游（Docs 修订）给出**，不得由 Slice 自行选择。每项都给出「必须回答什么 / 影响哪些章节 / 不解决会阻塞什么」。

| ID | 必须回答的问题 | 影响的 Docs 位置 | 阻塞 |
|---|---|---|---|
| **D-1** | `PAUSED → ResumeCase` 的**目标状态判定函数**是什么？取 (a) 恒 `OPEN`、(b) 恢复暂停前状态、还是 (c) 重新评估"必要 blocker"？若取 (b) 或 (c)，必须先定义 blocker / required-information 的**持久化对象、产生者与清除者**（当前 §7.2 无对象、§28.3 无端点、§23 无对应命令） | `V1技术设计.md` §6.6（`PAUSED` 行、`OPEN/WAITING` 目标）、§6.7 统一规则、§7.2、§23、§28.3；`V1产品需求.md` V1-C18 | `ResumeCase` 的目标状态 |
| **D-2** | 「`Safety` **重新有效**」的判定载体是什么？① 就是 `cases.status <> 'SAFETY_HOLD'`（则它不是独立前置条件，§6.6 应改写）；② 还是独立 Safety State 对象（则必须先定义该对象的模型、"有效"判定与解除者） | §6.6、§27、§7.7、§5 不变量 20 | `ResumeCase` 的 Safety 前置条件 |
| **D-3** | 「`Policy` **重新有效**」中的 `Policy` 指哪一个：§12 `Domain Policy`、`scene_package_version`、还是 §7.7A `compliance_feature_policies`？"有效"的判定事实是什么？ | §6.6、§12、§7.7A、§27B | `ResumeCase` 的 Policy 前置条件 |
| **D-4** | §6.6 的「关键副作用：暂停普通未来 schedule」是否允许**分期交付**？① 允许 → `PauseCase` 可作为"状态事实"先交付，但必须在 Spec 中声明**不满足 V1-C18 全量**；② 不允许 → `PauseCase` 的 Implement Gate 必须包含 Plan + Schedule（Phase 4），它就不再是 Phase 1 能力 | §6.6、§6.7、§24、§38 Phase 1 / Phase 4 | `PauseCase` 的 Phase 归属与 Implement Gate |
| **D-5**（不阻塞，但影响命令完整性） | `PauseCase` 的第 2 个触发来源「**交付条件要求**」指什么对象、由谁判定？当前无定义。若长期不定义，应在 §6.6 中明确 V1 只支持用户主动暂停 | §6.6 | 不阻塞，但 `PauseCase` 的触发面会被窄化为"仅用户主动" |

> **D-1 是硬阻断**：即使 D-2 / D-3 / D-4 全部解决，只要恢复目标函数未定，`ResumeCase` 仍不可冻结，而 `ResumeCase` 缺席会让 `PauseCase` 制造不可恢复状态。

---

## 7. 解冻条件（供下一轮使用）

- 若 **D-1 与 D-2 / D-3** 给出明文规则，且 **D-4 取①**：`PauseCase + ResumeCase` 可立即回到 Specify，Spec Gate 可在一轮内完成；Implement Gate = Slice 2（程序性）+ D-2/D-3 指定对象。
- 若 **D-1 给出规则但 D-4 取②**：`PauseCase` 的 Implement Gate 追加 Plan + Schedule，实质属 Phase 4，不应作为 Phase 1 的下一个 Slice。
- 若 **D-1 长期不解决**：该能力应从 V1 Phase 1 候选中移除，直到 `WaitForInformation` / blocker 模型被单独设计。

**不得**用以下方式"绕过" D-1：新增 `previous_status` 列；把 `OPEN/WAITING` 简写为 `OPEN`；用 `phase` 反推状态；把 blocker 集合塞进 `case_events.metadata`。

---

## 8. 本轮边界（如实记录）

- **未修改** `Docs/**`、`apps/**`、`packages/**`、`db/**`、`tests/**`、`scripts/**`。
- **未修改** 001—007 的任何冻结产物。
- **未创建** Plan / Checklist / Tasks / 任何代码 / migration / 测试。
- **未进入** 审计一、Implement、merge main。
- 上一轮 `specs/008-case-pause-resume/spec.md` 已**删除**（不是改写成"仍可用的 Spec"），其内容仅在本文件 §1 作为"已撤回结论"留痕。
- `specs/` 下不再存在 `008-*` 目录；`008` 编号**未被占用**。

---

## 附录 A — 本轮复核证据（可重放）

```bash
git rev-parse origin/main                     # ee9d07e059566884e0329fb0eb4a4ab9dbf8ea83
git ls-tree -r --name-only origin/main -- db/migrations   # 仅 001_initial_schema.sql
git show origin/feat/002-case-core:db/migrations/002_case_core.sql | sed -n '48,60p'
#   → cases 仅 9 列，status 为单值，无 previous_status
git grep -nE "blockers|waiting_for|required_information" origin/main -- db apps packages   # 空
git grep -nE "blockers|waiting_for|required_information" origin/feat/002-case-core -- db apps packages   # 空
git grep -lE "plan_versions|safety_states|risk_events|compliance_feature_policies|case_followup_schedules" \
  origin/main -- db apps packages      # 空
git grep -lE "plan_versions|safety_states|risk_events|compliance_feature_policies|case_followup_schedules" \
  origin/feat/002-case-core -- db apps packages   # 空
sed -n '533,592p' Docs/V1技术设计.md     # §6.6 / §6.7 原文
sed -n '3205,3240p' Docs/V1技术设计.md   # §28.3：无 WaitForInformation 端点
sed -n '2774,2812p' Docs/V1技术设计.md   # §24：case_followup_schedules.plan_version_id
```
