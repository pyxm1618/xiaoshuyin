# Feature Specification: Case 服务状态暂停 / 恢复（Case Service Status Pause / Resume）

**Feature Directory**: `specs/008-case-pause-resume`  
**Created**: 2026-11-07  
**Status**: Specify / Clarify **FROZEN** — READY FOR PLAN AI 2  
**V1 Phase**: Phase 1 — Common Core 地基（`Docs/V1技术设计.md` §38「Case Status / Phase」）  
**Stage**: 本轮只做 Specify / Clarify。**禁止进入 Plan / Checklist / Tasks / 审计一 / Implement。**  
**Docs baseline**: `Docs/V1产品需求.md` **v3.7**、`Docs/V1技术设计.md` **v3.12**（2026-11-06）  
**Repo baseline（2026-11-07 现场核对）**: `origin/main` = `ee9d07e059566884e0329fb0eb4a4ab9dbf8ea83`；本文件所在分支 `feat/008-case-pause-resume`，base SHA = `ee9d07e`（与 `origin/main` 同点）

> 本 Spec 是已批准 Xiaoshuyin 文档的下游实现投影，不得引入未获批准的产品语义。Docs 与本文冲突时，以 Docs 为准；本文只做投影与消歧。
>
> **Slice 边界**：本 Slice 只补一个真实能力：**让一个 Family 的 V1 管理主体把该 Family 中一个已存在的未结 Case 置为「服务暂停（PAUSED）」，并在之后把它恢复为「OPEN」**。它不是 Case 生命周期状态机、不是 `WaitForInformation`、不是失联判定、不是关闭 / 复发、不是 Safety runtime、不是 Phase 转换、不是 Plan / Task / Schedule / Notification。

---

## 0. Slice Selection Record（按能力与依赖推导，不按目录编号猜测）

### 0.1 仓库真实状态核对

核对方式：`git fetch --all --prune`、`git rev-parse`、`git rev-list --left-right --count origin/main...<ref>`、`git ls-tree`、`git diff --name-only origin/main...<ref> -- apps packages db tests`、任务文件原文。**未按编号、未按历史摘要、未按「Plan 已 PASS」推断。**

| 编号 | 目录 | 类型 | 真实状态（2026-11-07） | 与 Slice 8 的关系 |
|---|---|---|---|---|
| 001 | `specs/001-family-identity-core` | implementation | **已 merge main**（PR #9 主体、#10 current-family determinism、#13 final audit remediation）。`origin/main` 上真实存在 `authorize()` / `authz.ts` / `withRlsTransaction` / RLS / `readIdempotencyKey()` / `idempotency_keys` / `business_audit_events` / `persons` / `families` / `family_members` / 监护人同意 / `person_compliance_profiles` | **硬依赖（运行时可依赖）** |
| 002 | `specs/002-case-core` | implementation | runtime **在分支** `feat/002-case-core` = `d3c729b`，相对 `origin/main` 为 **44 ahead / 0 behind**；该分支已含 `cases` / `case_events` / `002_case_core.sql` / `003_case_idempotency_key_bytes.sql` / `routes/cases.ts`，且已把 `CASE_CREATE` 幂等传输收敛为 `readIdempotencyKey(req)`（header）。但 `tasks.md` 的 **T088—T100 仍全部 `[ ]`**（87 `[x]` / 13 `[ ]`），closeout 未执行，**未 merge main** | **硬依赖（合同 + 代码形状可读）+ Implement 硬阻断** |
| 003 | `specs/003-evidence-core` | implementation | 仅有 `spec / plan / tasks / contracts / checklists`；`origin/feat/003-evidence-core` = `cacf34c`（12 ahead / 56 behind），`git diff origin/main...origin/feat/003-evidence-core -- apps packages db tests` **为空** → **无 runtime** | 无依赖（不读不写） |
| 004 | `specs/004-case-participant-core` | implementation | 仅有 `spec / plan / tasks / contracts / checklists`；`a2d82c7`（17 ahead / 4 behind），同法核对 **无 runtime** | 无依赖 |
| 005 | `specs/005-invited-identity-binding-contract` | **合同**（非 implementation） | **已 merge main**（PR #11），main 上 `specs/005-.../spec.md` 为 spec-only | 无依赖 |
| 006 | `specs/006-identity-binding-runtime` | implementation 计划 | 仅有 `spec / plan / tasks / checklists`；`59b7bde`（4 ahead / 4 behind），同法核对 **无 runtime** | 无依赖 |
| 007 | `specs/007-case-primary-switch` | implementation 计划 | 仅有 `spec / plan / tasks / checklists`；`origin/feat/007-case-primary-switch` = `00db327`（7 ahead），本地另有 1 个未推送 commit；同法核对 **无 runtime**。其 `Specify / Clarify → Plan / Checklist / Tasks → 审计一 FINAL PASS → PLAN FROZEN` 是**计划阶段**结论 | **不依赖其运行时**；但同属 Case 控制面命令族，需**合并顺序协调**（见 §18） |

**main 的硬事实（可复核）**：

1. `git ls-tree -r --name-only origin/main -- apps/ packages/ db/` = **50 个文件**；`db/migrations/` 只有 `001_initial_schema.sql`。
2. `origin/main` **不含** `cases` / `case_events` / `case_status` / `case_phase` / `/api/v1/cases` 任何路径。当前 OpenAPI 只有 13 个 operation（auth / me / families / members / consents / compliance），**没有任何 Case operation**。
3. `packages/authorization/src/authorize.ts` 的 `Action` 联合当前为 `IDENTITY_SELF_READ | FAMILY_CREATE | FAMILY_READ | MEMBER_CREATE | MEMBER_UPDATE | GUARDIAN_CONSENT_REQUEST | GUARDIAN_CONSENT_GRANT | GUARDIAN_CONSENT_REVOKE | MINOR_PROCESSING`，**没有任何 CASE_* action**。
4. `apps/server/api/src/plugins/error-handler.ts` 的 `ERROR_MAP` **不含** `CASE_*`；`toHttpError()` 对未登记 code 回落到 **500**。因此任何新 Case 错误码**必须显式登记**，否则会变成 500（见 §18.7）。

> **「007 通过」≠ runtime 存在。** 同理，「002 有 44 个 commit」≠ Slice 2 已完成：其 closeout 任务未执行、分支未合并，main 上不存在 `cases`。

### 0.2 候选分析（最多 3 个）

#### 候选 A — Case 服务状态暂停 / 恢复（`PauseCase` / `ResumeCase`）

| 项 | 结论 |
|---|---|
| **解决什么真实产品问题** | 一个 Family 目前在系统里**只有一种服务状态**：`OPEN`。当家庭需要「先停一停」（住院、父母分居协商、暂时无力执行、等待关键条件）时，产品没有任何表达方式；用户只能继续留在主线里，或被迫退出。V1 已批准的六个 Case Status 中，**没有任何一个可以被真实产生**（`cases.status` 只能由创建写入 `OPEN`）。 |
| **上游依据** | `Docs/总产品需求.md` §6「多问题管理」：「候选问题记录、必要切换、**暂停**和复发重开**从 V1 成立**」；同文「用户可**暂停**、退出或拒绝某项行动；必要条件暂不具备时可等待」；「全过程另有明确出口：…用户**暂停**或退出…」。`Docs/V1产品需求.md` V1-C18「用户可以**暂停、恢复**和退出；普通提醒必须随状态和授权停止」；§2.4（阶段与服务状态分开，示例 `PAUSED + EXECUTION`）；V1-X04（暂停 / 退出须有真实验收）。`Docs/V1技术设计.md` §6.6 两行转换（`OPEN/WAITING → PauseCase → PAUSED`，`PAUSED → ResumeCase → OPEN/WAITING`）、§23（`PauseCase` / `ResumeCase` 是正式 Domain Command）、**§28.3 已冻结端点 `POST /api/v1/cases/:id/pause`、`POST /api/v1/cases/:id/resume`**、§28.11 U04（Case 总览必须覆盖 `PAUSED` 等非理想状态）、§39 V1-C18 行、§38 Phase 1「Case Status / Phase」。 |
| **现有 owner** | **无**。Slice 2 只建容器，其 FR-018 明文禁止 `pause` / `resume` 路由；Slice 7 的 Non-Goals 第 1 条明文不实现 `PauseCase` / `ResumeCase`、不改变任何 `status`。与 001—007 **零重叠**。 |
| **前置依赖** | Slice 1（已合并，授权 / 幂等 / 审计 / RLS）；Slice 2（`cases` 9 列、`case_events`、`version`、`is_primary`、Family 锁原语、事件 / 审计 / 幂等词汇）。无 Phase 2—5 对象前置。 |
| **为什么现在适合** | 三个条件同时成立：(a) 上游**明文**要求 V1 存在「暂停 / 恢复」；(b) 上游**已冻结**两个端点的形状与两行状态转换；(c) 事实的**产生者就是用户本人**，不需要 AI、Assessment、Scene、Plan、Schedule 任何未来对象。它唯一的副作用（暂停未来普通 schedule / 提醒）属 Phase 4，可用前向义务冻结（与 Slice 7 处理「旧任务和提醒如何处理」同一手法）。 |
| **能否独立成 Slice** | 能。一个状态、两条命令、一组前置条件、一组冲突语义、一组不变量、一个事务边界。 |
| **Semantic blocker** | **NO**（详见 §0.2.1 逐项判定） |
| **Programmatic blocker** | **YES** — Slice 2 未 closeout、未 merge main；`origin/main` 上不存在 `cases`。 |
| **现在冻结 Spec 会不会被迫替未来产品做决定** | **NO**。见 §0.2.1 的三条边界声明（`WAITING` 不可达、`Plan/Policy` 谓词条件化、`Schedule` 抑制前向义务）。 |

##### 0.2.1 为什么这不是 Semantic blocker（逐条回答「不知道什么」）

| 冻结前必须知道的事 | Docs 是否已决定 | 本文如何处理 |
|---|---|---|
| 谁产生「暂停」这个事实 | **是**。§6.6「有权用户明确请求」；V1-C18「用户可以暂停」 | 由该 Family 的 V1 管理主体（Slice 1 / 2 已冻结的唯一「有权用户」= 创建 Family 的 ADULT Person）发起 |
| 谁确认 | **是**。同一主体，无需二次确认流程 | 命令即确认；不建审批流 |
| 什么时候发生 | **是**。用户主动请求 | 任意时刻，只要前置条件满足 |
| 状态如何迁移 | **部分是**。§6.6 冻结 `OPEN/WAITING → PAUSED`、`PAUSED → OPEN/WAITING` | 本 Slice 只实现**当前可达**的 `OPEN ↔ PAUSED`；`WAITING` 不可达（无 blocker 对象），见 §6.6 / §17.3 |
| 与未来对象如何关联 | **是（方向）**。§24—§26 / Phase 4 | 冻结为**前向义务**（§16），现在不实现、不伪造 |
| 是否会与 001—007 重叠 | **否**。002 FR-018、007 Non-Goals 均明文排除 | 只**精确收窄** 002 的越界断言（§18.1 / §18.2） |

**三条边界声明（本 Slice 不替未来做决定）**：

1. **`WAITING` 不可达**：`WaitForInformation` 要求「必要 blocker 非空」，而 `Docs/V1技术设计.md` §7.2 的内容表组中**没有任何 blocker 对象**，§28.3 也**没有** `WaitForInformation` 端点。因此本 Slice 不实现 `WaitForInformation` / `ResumeAfterInformation`，也**不定义**「从 `WAITING` 暂停后恢复到哪里」。它只声明：一旦某个未来 Slice 让 `WAITING` 可达，`PauseCase` / `ResumeCase` **必须被重新冻结**（§16 前向义务 1），不得靠猜测补齐。
2. **`Plan` / `Policy` 谓词条件化**：§6.6 对 `ResumeCase` 要求「`Plan` 均重新有效」，但 Plan 对象属 Phase 4、当前不存在。本 Slice **不实现**该检查，也**不声称已检查**；它冻结为「对象存在时才生效」的条件性谓词（§6.7），并且**禁止**用「不存在所以拒绝」把 `Resume` 变成死路（那会让 V1-C18 在当前阶段不可实现）。
3. **`Schedule` 抑制前向义务**：§6.6 的副作用「暂停普通未来 schedule」当前无对象可操作。本 Slice **不伪造** schedule 表、job 或通知，只冻结后置不变量与前向义务（§16）。

#### 候选 B — Problem Formulation 核心（`PresentProblemFormulation` / `ConfirmProblemFormulation`）

| 项 | 结论 |
|---|---|
| 解决什么真实产品问题 | Assessment 之后形成可纠正、可确认、可争议的问题理解版本（V1-C04、§2.5、§29.1）。 |
| 上游依据 | V1-C04；§2.5；§5 不变量 6/7；§7.2 `problem_formulations` 字段清单；§29.1 事务；§28.3 `GET .../problem-formulations/current`、`.../confirm`、`.../dispute`、`.../corrections`。 |
| 现有 owner | 无（Slice 3 只做 Evidence；007 明文不拥有 PF）。 |
| 前置依赖 | Slice 3 runtime（`assertions` / `observations` / `dialogue_messages`）+ Phase 2 Assessment + Phase 3 AI。 |
| 为什么现在**不**适合 | **§28.3 只冻结了 `GET current` / `confirm` / `dispute` / `corrections`，没有任何创建或呈现入口**。§23 的 `PresentProblemFormulation` 没有对应端点。也就是说「谁产生第一份 formulation 内容」在已批准契约面上是**空缺**：Assessment 产出、Scene 确定性拼装、AI 起草，三条都可能，Docs 未选。同时 `evidence_refs[]` 依赖的 `assertions` 在本仓库**没有 runtime**。 |
| 能否独立成 Slice | 对象本身能独立，但现在**没有合法生产者、没有证据来源**。 |
| Semantic blocker | **YES** — 生产者与创建入口未定；替产品选一种就是把推测写成合同。 |
| Programmatic blocker | **YES** — 003 无 runtime。 |
| 现在冻结会不会替未来做决定 | **YES** — 会。 |

#### 候选 C — Safety State 核心（`SAFETY_HOLD` / `EnterSafetyHold` / `ResolveRisk`）

| 项 | 结论 |
|---|---|
| 解决什么真实产品问题 | 任意阶段被安全信号打断，普通生成 / 推进 / 提醒停止，只返回审核过的现实支持内容（V1-C25、§27、§5 不变量 12/20/28）。 |
| 上游依据 | V1-C25；§5 不变量 12/20/28；§6.6 `EnterSafetyHold` / `ResolveRisk` 两行；§7.7 `risk_events` / `support_resources`；§23 `ResolveRisk`；§27.1—§27.3；§38 Phase 1 明确列入「Safety State / SAFETY_HOLD 不变量 / 确定性 precheck 接口 / Domain Command guard」。 |
| 现有 owner | 无（007 只读取 `status` 谓词，明文不实现 Safety）。 |
| 前置依赖 | 已审核 Safety 规则内容（V1-X01）、支持资源内容、`risk_review` 模型路由（Phase 3）、能执行复核的「有权角色」（§28.10 staff 能力）。 |
| 为什么现在**不**适合 | 三个**语义**缺口同时存在：(a) **触发者**——§27.1 的确定性 precheck 需要「当前已审核场景规则」，仓库与 Docs 中**没有**可执行的已审核风险规则集；§27.2 的模糊风险依赖 Phase 3 模型路由。(b) **解除者**——§6.6 要求 `ResolveRisk` 由「规定复核证据和**有权角色**完成」，但 V1 未定义该角色是谁（用户？staff？），§28 也**没有**任何 Safety 端点。(c) **出口内容**——§27.3 要求「返回审核过的固定支持内容」，该内容不在仓库内。现在做只能得到「一张表 + 一个没有任何合法触发者的命令」，正是「空壳」。 |
| 能否独立成 Slice | 形态上能，但现在只能交付空壳。 |
| Semantic blocker | **YES** — 触发者、解除者、出口内容三者皆未定。 |
| Programmatic blocker | **YES** — 无可执行规则内容、无 Phase 3 路由。 |
| 现在冻结会不会替未来做决定 | **YES** — 会。 |

### 0.3 结论

```text
RECOMMENDED SLICE 8 = Case 服务状态暂停 / 恢复（PauseCase / ResumeCase）
```

选择依据：它是当前**唯一**同时满足「上游明文要求」「上游已冻结端点与状态转换」「事实产生者就是用户本人」「无其他 Slice owner」「单一能力可独立交付」五项，且**没有语义阻断**的候选。它唯一的阻断是**程序性**的 Slice 2 合并，因此可以现在冻结 Spec，但不能现在 Implement。

### 0.4 编号说明

`001`—`007` 已全部占用（`005` 是合同，`006` 是它的 runtime 计划，`007` 是计划冻结）。下一可用 implementation 编号是 **008**。编号只是目录约定；本 Slice 的选择依据是 §0.2 的能力与依赖，不是编号。

---

## Upstream Traceability

| Upstream ID / Section | Source | 本 Slice 的投影 |
|---|---|---|
| V1-C18 | `Docs/V1产品需求.md` §24 | 「用户可以**暂停、恢复**和退出；普通提醒必须随状态和授权停止。」——本 Slice 实现前半句的 Case 级形态；后半句属 Phase 4，冻结为前向义务 |
| §2.4 | `Docs/V1产品需求.md` | 阶段与服务状态**分开保存、不能混成一个字段**；示例 `PAUSED + EXECUTION` 表示「原来正在执行，但当前暂停」 |
| V1-C21 | `Docs/V1产品需求.md` §24 | 跨成员 / 跨家庭访问必须按真实授权隔离，不能靠前端隐藏 |
| V1-C24 | `Docs/V1产品需求.md` §24 | AI 只能提出候选判断，不能独立确认；暂停 / 恢复只能由本人显式命令 |
| V1-C25 | `Docs/V1产品需求.md` §24 | Safety 可在任意阶段中断普通流程，不可被普通操作绕过 |
| V1-C27 / V1-C28 | `Docs/V1产品需求.md` §24 | 失败必须返回真实状态；重复 / 并发 / 重试不得制造重复业务结果 |
| V1-X04 | `Docs/V1产品需求.md` §26 | 「暂停、退出」路径必须有真实验收 |
| U04 | `Docs/V1产品需求.md` §23 | 「查看当前主要 Case 与阶段」——暂停后必须立即反映真实 `status` |
| §6「多问题管理」 | `Docs/总产品需求.md` | 「候选问题记录、必要切换、**暂停**和复发重开**从 V1 成立**，V3 增强完整管理。」——确认暂停属 V1，不是 V3 功能 |
| 「用户可暂停、退出或拒绝某项行动」 | `Docs/总产品需求.md`（持续负责边界） | 暂停是用户权利，不是运营动作 |
| 「全过程另有明确出口」 | `Docs/总产品需求.md` | 「用户**暂停**或退出」是主链路之外的正式出口，必须保留真实状态，不得压成「已解决」 |
| §5 不变量 17 | `Docs/V1技术设计.md` | 重复提交、Worker retry 和并发不能产生重复业务结果 |
| §5 不变量 19 | `Docs/V1技术设计.md` | 只有当前 primary Case 可以进入 / **恢复普通执行**——`ResumeCase` 的 primary 守门依据 |
| §5 不变量 20 | `Docs/V1技术设计.md` | `SAFETY_HOLD` 不能被普通暂停、主线切换或恢复命令覆盖 |
| §5 不变量 28 | `Docs/V1技术设计.md` | Compliance / Safety / Authorization 是独立 Gate，任一阻断时普通命令不得绕过 |
| §6.1 / §6.2 | `Docs/V1技术设计.md` | Case Status 与 Phase 的正式词汇与取值；二者独立存储、不可互推 |
| §6.6 | `Docs/V1技术设计.md` | 两行转换：`OPEN/WAITING → PauseCase → PAUSED`（暂停普通未来 schedule）、`PAUSED → ResumeCase → OPEN/WAITING`（不补发过期提醒）；统一规则「primary 与 Safety 统一守门适用于 Resume、Confirm Formulation、Confirm Goal、Activate Plan、Review 后继续推进」——**`Pause` 不在此列** |
| §7.2 | `Docs/V1技术设计.md` | `cases` / `case_events` 属 Case 表组；本 Slice 不新增表 |
| §7.8 | `Docs/V1技术设计.md` | `case_events` / `business_audit_events` 保留为领域历史与审计 |
| §8.1 | `Docs/V1技术设计.md` | 「一个家庭最多一个当前主要未结 Case」由数据库保证；暂停**不放宽**该不变量 |
| §8.5 | `Docs/V1技术设计.md` | `actor_id + command_type + idempotency_key` 幂等；重复相同请求返回原结果，同 key 不同 payload 返回 409 |
| §8.6 | `Docs/V1技术设计.md` | Case 等关键聚合使用 `version`；高影响修改要求 expected version / If-Match；旧版本请求不能覆盖新状态 |
| §9 / §9.1 | `Docs/V1技术设计.md` | 统一 `authorize()`；按当前目标 Family 判定；`case_id` 只是待验证参数；RLS 为第二道防线 |
| §23 | `Docs/V1技术设计.md` | `PauseCase` / `ResumeCase` 是正式 Domain Command；模型只能 request / propose，不能 force / confirm |
| §28.3 | `Docs/V1技术设计.md` | 已批准契约面：`POST /api/v1/cases/:id/pause`、`POST /api/v1/cases/:id/resume` |
| §28.11 U04 | `Docs/V1技术设计.md` | Case 总览必须覆盖的非理想状态包含 `PAUSED` |
| §37.2 | `Docs/V1技术设计.md` | 跨家庭与无授权访问是硬阻断；重试不重复产生业务结果 |
| §38 Phase 1 | `Docs/V1技术设计.md` | 「Case Status / Phase」属 Phase 1；本 Slice 不越入 Phase 2—6 |
| §39 V1-C18 行 | `Docs/V1技术设计.md` | 验收明文：「暂停/恢复/退出真实；失联需真实联系证据」 |
| Slice 2（`specs/002-case-core`） | 已冻结的下游投影 | `cases` 9 列、`status` / `phase` / `version` / `is_primary` / `case_events` / 事件与审计词汇 / Family 锁原语 / `CASE_CREATE` 幂等类型归 Slice 2；其 FR-018 明文排除 `pause` / `resume` 路由 |
| Slice 7（`specs/007-case-primary-switch`） | 已冻结的下游投影 | 只作为**同族命令的一致性参照**：`SwitchPrimaryCase` 不恢复、不改变 `status` / `phase`；其 Q15 已裁定「目标处于 `WAITING` / `PAUSED` / `LOST_CONTACT` 时允许切换且状态保持不变」。本 Slice 不修改该结论 |

**Blocking rule**: 任何无法追溯到上表的扩展必须标记 `NEEDS UPSTREAM DECISION` 且不得实现。本 Spec 未使用该标记。

---

## 1. Problem

`Docs/V1技术设计.md` §6.1 定义了六个 Case Status 取值，Slice 2 也已把它们写进数据库枚举；但**当前系统不存在任何能产生非 `OPEN` 状态的命令**：

1. `cases.status` 只在创建时被写成 `OPEN`，此后没有任何合法写入路径。六个状态中，`WAITING`、`PAUSED`、`LOST_CONTACT`、`SAFETY_HOLD`、`CLOSED` 全部**不可达**——它们是死词汇，不是一个可用能力。
2. 这直接让已批准的用户职责无法成立：V1-C18 要求「用户可以暂停、恢复」，§28.11 的 U04 要求 Case 总览覆盖 `PAUSED`，§39 的 V1-C18 验收要求「暂停/恢复/退出真实」。**一个不可产生的状态无法验收。**
3. 产品上它造成一个真实空洞：家庭遇到「现在做不了，但不想退出」的情形（住院、父母分居协商、等待学校反馈、家长短期无力执行）时，系统只有两个都不对的选项——继续留在主线里假装在推进，或关闭 Case 假装已结束。`Docs/总产品需求.md` 把「用户暂停」写成主链路之外的**正式出口**，并要求「保留真实状态，不能为了走完主链路把这些情况压成『已解决』」。当前实现恰恰只能把它压成「继续」。
4. 架构上它是一颗定时炸弹：Phase 4 的 Plan / Task / Follow-up Schedule / Notification 全部需要「这个 Case 现在是否在服务中」这个判断。如果 `PAUSED` 在 Phase 4 才被补上，Plan 激活、任务推进、提醒发送都会先按「只有 `OPEN` 存在」写死，之后再把暂停语义反向塞进四个子系统——这正是 Slice 7 对「不可变 primary」描述的同一类缺陷：**唯一性/可暂停性必须与状态本身成对存在，否则状态只是一个标签。**

因此本 Slice 的存在理由不是「Case 还缺两个接口」，而是：**已批准的六个服务状态里，必须至少有一个非 `OPEN` 状态是真实可达、可验收、可被后续系统守门的。**

**Why now**：上游已在 §28.3 冻结两个端点、§6.6 冻结两行转换、§23 把两条命令列为正式 Domain Command、§28.11 把 `PAUSED` 写进 U04 验收面；而 Slice 2 明文把 `/pause` / `/resume` 排除在自身范围外，Slice 7 也明文不实现。这个能力**没有任何 owner**，且它不依赖任何 Phase 2—5 对象即可成立（产生者就是用户本人）。继续往后做 Phase 2 / 4，所有「这个 Case 是否在服务中」的判断都会建立在一个不可产生的状态上。

---

## 2. Goal

**Objective（一句话）**：让一个 Family 的 V1 管理主体能把该 Family 中一个已存在的未结 Case 原子地置为「服务暂停（`PAUSED`）」，并在条件允许时原子地恢复为「`OPEN`」——不改变阶段、不改变主线归属、不产生任何其他业务副作用。

本 Slice 完成后，系统新增以下真实能力：

1. 一个 Family 可以**真正把一条主线停下来**：`POST /api/v1/cases/:id/pause` 把 `status` 从 `OPEN` 改为 `PAUSED`，`phase` 原样保留（例如 `PAUSED + EXECUTION`），`is_primary` 不变。
2. 该 Family 可以**真实恢复**：`POST /api/v1/cases/:id/resume` 把 `status` 从 `PAUSED` 改回 `OPEN`；恢复只对当前 primary 成立。
3. 两个动作都在**一个事务**内完成：状态写入 + `version` 前进 + 一条 `case_events` + 一条 `business_audit_events` + 幂等结果快照一起提交；任一步失败整体不生效。
4. 暂停 / 恢复的**完整往返历史**可重建（`OPEN→PAUSED→OPEN→PAUSED…` 每一跳都有不可变记录，不被覆盖）。
5. 并发、重试、重复提交下：同一请求重放返回原结果且不追加第二条历史；不同请求并发时最多一次生效，另一次得到真实的冲突状态而非静默覆盖。
6. 系统从此有了第一个**可被后续子系统守门**的非 `OPEN` 状态：`PAUSED` 的 Case 不得进入或恢复普通执行（§5 不变量 19 的暂停侧对偶），其未来普通 Schedule 不得继续（前向义务）。

---

## Scope

### In Scope

本 Slice 交付且只交付：

1. `POST /api/v1/cases/:id/pause` 一个命令：把指定 Case 从 `OPEN` 置为 `PAUSED`。
2. `POST /api/v1/cases/:id/resume` 一个命令：把指定 Case 从 `PAUSED` 置为 `OPEN`。
3. 两个命令的前置条件、冲突优先级、错误语义、幂等与并发语义。
4. 状态写入与 `version` 前进在同一事务内原子完成，并同步写两侧历史与审计。
5. 该命令所需的授权 action、幂等 command type、领域事件 / 业务审计词汇（具体字面量由 Plan 在既有词汇表内决定）。
6. 对既有 Slice 2 越界守卫的**精确收窄**：只放行这两个端点，其余禁止项全部保留。
7. 「`PAUSED` 的 Case 不处于普通执行中」这条后置不变量的冻结，以及它在 Phase 4 的前向义务。

### Out of Scope

（详细的反扩散清单见 §3 Non-Goals；此处只列能力面。）

1. `WAITING` 及其两个命令（`WaitForInformation` / `ResumeAfterInformation`）。
2. `LOST_CONTACT` / `UserReturned`。
3. `SAFETY_HOLD` 的建立 / 解除（`EnterSafetyHold` / `ResolveRisk`）。
4. `CLOSED` / `CloseCase` / Outcome / Closure Reason / Referral / `CreateRecurrence`。
5. 任何 `phase` 转换（`StartAssessment` / `PresentProblemFormulation` / `ConfirmProblemFormulation` / `ConfirmGoal` / `ActivatePlan` / `OpenReview` / `CompleteReview` / `EnterMaintenance`）。
6. 主线切换（Slice 7 拥有）；本 Slice 不新增、不修改 `/switch-primary`。
7. Follow-up Schedule / Task / Notification / pg-boss job 的创建、迁移、取消或抑制。
8. Plan / Goal / Intervention / Review / Assessment / Evidence / Problem Formulation。
9. Safety 规则、风险词检测、支持资源、Referral。
10. Participant / 邀请 / 身份绑定 / 孩子参与。
11. 任何 UI、运营后台、数据权利（查看 / 更正 / 导出 / 删除）。
12. V3 的完整多问题 / 多人管理、暂停原因分析、暂停时长统计。

---

## 3. Non-Goals

本 Slice **明确不做**（防止实现 AI 顺手扩散）：

1. **不实现 Case 生命周期状态机**：不实现 `WaitForInformation`、`ResumeAfterInformation`、`MarkLostContact`、`UserReturned`、`CloseCase`、`CreateRecurrence`、`EnterSafetyHold`、`ResolveRisk`。只实现 `PauseCase` / `ResumeCase` 两条命令。
2. **不实现 Case Phase 状态机**：不写 `cases.phase`。`phase` 在本 Slice 中只被**读取**用于防御性校验，永不写入。
3. **不实现 Safety**：不建 `risk_events` / `safety_states` / `support_resources`，不做风险词检测，不产出支持内容。本 Slice 只把 §5 不变量 20 要求的**状态谓词**放进守卫（`status = SAFETY_HOLD` 时拒绝暂停 / 恢复）。
4. **不实现关闭 / 复发**：不写 Outcome、Closure Reason、Referral、Case 间关联。
5. **不实现 Schedule / Task / Notification 的抑制、取消或迁移**：当前不存在这些对象；本 Slice 只冻结后置不变量与 Phase 4 的显式前向义务（§16）。
6. **不建「暂停审批流」**：不引入暂停原因分类、审批、多人投票、时长上限、自动恢复、超时提醒。
7. **不引入 AI 参与**：不生成暂停理由、不建议何时暂停、不允许模型或 Worker 调用该命令（V1-C24、§23）。
8. **不新增第二真相源**：不加 `/cases/current`、不新增 `is_paused` / `paused_at` / `previous_status` / `pause_reason` / `paused_by` 等列，不在 `families` 上镜像状态，不用列表排序伪装「已暂停」。
9. **不扩展可见性**：不定义孩子 / 其他成员 / Participant 在暂停后能看到什么；不建立 Visibility Matrix、Case role、RBAC。
10. **不替 `Resume` 补 `Plan` / `Policy` 检查**：对象不存在时不伪造、不声称已检查（§6.7）。
11. **不做数据权利**：不实现查看 / 更正 / 导出 / 删除，不做暂停历史对外导出。
12. **不做 UI**：微信小程序与运营后台页面属 §28A。
13. **不优化性能基线**：不发明 p95 / 并发上限（§37.2 未给出）。
14. **不把暂停当退出**：`PAUSED` 不是「用户退出」，不得写 `CLOSED`、不得释放 primary 槽位、不得被统计为「已结束」。

---

## 4. Ownership

### 4.1 本 Slice 拥有（业务事实与行为）

| 拥有的对象 / 事实 | 说明 |
|---|---|
| 「Case 当前是否处于服务暂停」的**变更**语义 | `PauseCase` / `ResumeCase` 是除创建外唯一允许把 `status` 写成 `PAUSED` 或从 `PAUSED` 写出的运行时命令 |
| 两条命令的前置条件、冲突优先级与求值顺序 | 含 `OPEN`/`PAUSED` 源状态、`SAFETY_HOLD` / `CLOSED` 拒绝、`Resume` 的 primary 守门、陈旧视图拒绝 |
| 「暂停不改变阶段与主线归属」的不变量 | 防止后续 Slice 把暂停当隐式阶段回退或主线释放 |
| 暂停 / 恢复产生的 `case_events` 与 `business_audit_events` 的**业务含义** | 具体列与枚举字面量由 Plan 在既有词汇表内决定 |
| `CASE_PAUSE` / `CASE_RESUME` 幂等命令类型 | 命令类型的所有权与 canonical payload 语义 |
| Case 授权的两个新增 action（暂停、恢复） | 复用 Slice 1 `authorize()` 的形状与 Slice 2 的管理主体判定，只新增 action |
| 「`PAUSED` 的 Case 不处于普通执行中」这条后置不变量及其前向义务 | 后续 Phase 4 子系统必须守门，不得各自重新定义 |

### 4.2 本 Slice 只消费，不拥有

| 对象 / 能力 | 拥有者 | 本 Slice 的边界 |
|---|---|---|
| `cases` 容器、`status` / `phase` 字段与**词汇**、`version`、`is_primary`、`created_by_person_id` | Slice 2 | 只读 + 仅写 `status` / `version` / `updated_at`；不改其它列语义，不新增列 |
| `cases_one_primary_open_per_family` 数据库不变量 | Slice 2 | 只依赖，不重建、不弱化；暂停**不用**该槽位释放 |
| Case 管理主体 = 创建 Family 的 ADULT Person | Slice 1 / 2 | 只复用，不重新定义、不放宽、不新增 Case role |
| `authorize()` / `withRlsTransaction` / RLS policy 基线 | Slice 1 | 增量使用；新增 action 必须经 reviewed 变更，不得私建第二套授权 |
| `Idempotency-Key` header 合同（8—128）、`idempotency_keys` 重放快照 | Slice 1 | 新增两个 command_type，不改合同、不新增 body 字段 |
| `business_audit_events` / `case_events` 基础设施 | Slice 1 / 2 | 新增事件 / 审计词汇，不建第二套审计框架 |
| Family 解析（NONE / RESOLVED / AMBIGUOUS）与错误映射 | Slice 1 | 只复用，不定义第二套 Family 错误码 |
| Family 行锁原语 `lockFamilyForPrimaryDecision()` | Slice 2 | **不复用**（见 §12.3：本命令需要的是 Case 行锁，不是 primary 决策锁）；不修改该函数 |

### 4.3 本 Slice 明确不拥有（由其他 Slice 拥有）

- Case 容器、创建 / 列表 / 读：Slice 2。
- 主线切换：Slice 7。
- Case Status 其余五条转换（`WAITING` / `LOST_CONTACT` / `SAFETY_HOLD` / `CLOSED` / 复发）：未来 Status / Safety / Closure Slice。
- 全部 Phase 转换：未来 Phase Slice（依赖 Assessment / Formulation / Goal / Plan / Review）。
- Participant / 邀请 / 身份绑定：Slice 4 / 005 / 006。
- Evidence（Statement / Observation / Fact / Hypothesis）：Slice 3。
- Problem Formulation：未来 PF Slice。
- Schedule / Task / Notification / pg-boss：Phase 4。

---

## 5. Actors

| Actor | 能做什么 | 不能做什么 |
|---|---|---|
| **Family V1 管理主体**（创建该 Family 的 ADULT Person，Slice 1 / 2 冻结语义） | 对自己 Family 中 `status = OPEN` 的任一 Case 发起暂停（含候选 Case）；对 `status = PAUSED` 且 `is_primary` 的 Case 发起恢复；可反复暂停 / 恢复 | 不能操作其他 Family 的 Case；不能暂停 `CLOSED` / `SAFETY_HOLD` / `LOST_CONTACT` / `WAITING` 的 Case；不能恢复非 primary 的 Case；不能指定目标 `status` / `version` / 事件类型；不能跳过授权、幂等或审计 |
| **同一 Family 的普通成员**（非管理主体） | 无 | 不能暂停 / 恢复；本端点统一返回 `404 CASE_NOT_FOUND`，不泄露 Case 是否存在、状态或谁是 primary |
| **Guardian（非该 Family 成员）** | 无 | 不能暂停 / 恢复；Family 上下文未合法解析，沿用 Slice 1 语义，不得被转换为 Case 错误码 |
| **其他 Family 的 Actor** | 无 | 不能暂停 / 恢复；跨家庭为硬阻断（§37.2） |
| **未来 Participant（孩子 / 受邀成员）** | 本 Slice 不赋予任何暂停 / 恢复能力 | 不得因参与关系获得服务状态控制权 |
| **内部员工 / 运营** | 无 | 不提供后台代操作入口；不建立 staff assignment 语义；不实现「运营替家庭暂停」 |
| **AI / 模型 / Worker** | 无 | 不得调用该命令、不得代用户确认、不得自动暂停或自动恢复（V1-C24、§23） |
| **系统 / 定时任务** | 无 | 不实现「交付条件要求暂停」（§6.6 的第二个触发来源）自动暂停；本 Slice 只有用户显式命令一种产生路径 |

---

## 6. Domain Semantics

### 6.1 词汇

- **服务状态（`status`）**：`cases.status`，取值 `OPEN` / `WAITING` / `PAUSED` / `LOST_CONTACT` / `SAFETY_HOLD` / `CLOSED`（Slice 2 已冻结枚举）。表示「当前服务是否可推进」。
- **阶段（`phase`）**：`cases.phase`，表示正常问题解决进行到哪里。**与服务状态正交，不可互推**（§6.1 / §6.2）。
- **暂停（pause）**：把 `status` 从 `OPEN` 置为 `PAUSED` 的单个原子命令。`phase` 保持原值。
- **恢复（resume）**：把 `status` 从 `PAUSED` 置回 `OPEN` 的单个原子命令。`phase` 保持原值。
- **未结（not closed）**：`status != CLOSED`。
- **服务中（in service）**：`status = OPEN`。本 Slice 之后，这是唯一「可被普通推进」的服务状态（§6.6 后置不变量）。
- **管理主体**：`families.created_by_person_id` 指向的 ADULT Person（Slice 1 / 2 冻结）。

### 6.2 命令语义

```text
PauseCase(family, targetCase, actor, observedVersion, idempotencyKey)
ResumeCase(family, targetCase, actor, observedVersion, idempotencyKey)
```

- `family`：由 Slice 1 的 current-family 解析得到的真实 Family，不是客户端声明。
- `targetCase`：路径参数，**未验证参数**；必须在同一 RLS 事务内被证明属于该 Family。
- `observedVersion`：调用方看到的 `cases.version`，用于 §8.6 的陈旧视图拒绝。
- `idempotencyKey`：`Idempotency-Key` header（Slice 1 冻结，8—128），不是 body 字段。
- 两条命令**都不携带业务内容**：没有 `reason`、没有 `note`、没有目标状态字段。上游 §6.6 只要求「有权用户明确请求」，未要求理由；本 Slice 不发明理由字段（见 §21 Q5）。

### 6.3 前置条件与冲突优先级

判定顺序见 §6.3A，**不得重排**。冲突类别（每类一个业务含义，HTTP 类别见 §14）：

| # | 条件 | `PauseCase` | `ResumeCase` | 冲突类别 |
|---|---|---|---|---|
| C1 | 已认证 | 必需 | 必需 | 未认证 |
| C2 | 当前 Family 合法解析 | 必需 | 必需 | Family 未找到 / 歧义（沿用 Slice 1） |
| C3 | Case 在当前 Family 内存在 | 必需 | 必需 | 目标不可见（统一 `CASE_NOT_FOUND`） |
| C4 | actor 是管理主体 | 必需 | 必需 | 无权（**对外统一为 `CASE_NOT_FOUND`**） |
| C5 | 幂等重放 / 冲突 | 先判定 | 先判定 | 重放返回原结果；同 key 不同 payload 冲突 |
| C6 | `observedVersion` = 当前 `version` | 必需 | 必需 | 陈旧视图 |
| C7 | `status = OPEN` | **必需** | 禁止（此时应报「未暂停」） | 状态冲突 |
| C8 | `status = PAUSED` | 禁止（此时应报「已暂停」） | **必需** | 状态冲突 |
| C9 | `status != CLOSED` 且 `phase != CLOSED` | 必需 | 必需 | 已关闭 |
| C10 | `status != SAFETY_HOLD` | 必需 | 必需 | 安全状态（§5 不变量 20） |
| C11 | `status != LOST_CONTACT` | 必需 | 必需 | 状态冲突（§6.6 未批准该源状态） |
| C12 | `is_primary = true` | **不要求** | **必需** | 非主线（§5 不变量 19） |

**关于 C12 的不对称（上游明文，不是本 Slice 的选择）**：§6.6 对 `PauseCase` 的行**不要求 primary**，而统一规则明确把 `Resume` 列入「primary 守门」清单、**未**把 `Pause` 列入。因此：非 primary 的 Case 可以被暂停，但只有 primary 才能被恢复。这不是遗漏，是投影。

**关于 C7 / C8 与 C9 / C10 / C11 的关系**：`CLOSED` / `SAFETY_HOLD` / `LOST_CONTACT` 都不是 `OPEN`，因此 C7 已足以拒绝 `PauseCase`；但它们必须**单独给出冲突类别**，不得混成「状态不对」，否则客户端无法区分「已关闭」「安全状态」与「已暂停」三种真实业务含义。

**P9 内部判定优先级（MUST，不得重排）**：实现不得按表的行序逐条短路，否则 `CLOSED` 会被误报为「已暂停」。判定必须按下列顺序，命中即返回：

| 序 | 条件 | 冲突类别 |
|---|---|---|
| 1 | `status = 'CLOSED'` 或 `phase = 'CLOSED'` | 已关闭 |
| 2 | `status = 'SAFETY_HOLD'` | 安全状态 |
| 3 | `status = 'LOST_CONTACT'` | 失联 |
| 4 | `PauseCase` 且 `status = 'PAUSED'` | 已暂停 |
| 5 | `ResumeCase` 且 `status <> 'PAUSED'` | 未暂停 |
| 6 | `PauseCase` 且 `status <> 'OPEN'`（含 `WAITING` 等任何未批准源状态） | 其他状态冲突（fail-closed） |
| 7 | `ResumeCase` 且 `is_primary = false` | 非主线 |

### 6.3A 运行时求值顺序（MUST，不得重排）

```text
P1 认证（route-level onRequest，先于 body 解析）
P2 解析 current Family：NONE → 404；AMBIGUOUS → 409；RESOLVED → 继续
P3 withRlsTransaction：设置 app.family_id
P4 读取目标 Case（受 RLS 约束）→ 不存在 / 跨家庭 → 404 CASE_NOT_FOUND
P5 authorize()：以「creator 事实 + membership 事实」判定管理主体
   → DENY → 统一 404 CASE_NOT_FOUND（不得落到通用 403，不得泄露存在性）
P6 幂等：reserve → replay 直接返回原结果；mismatch → 409
P7 对目标 Case 行加锁并**重新读取** status / phase / is_primary / version
P8 observedVersion != 当前 version → 409 陈旧视图（零写入）
P9 领域前置（§6.3 的 C7—C12，用 P7 锁定后的值判定）→ 不满足 → 409 对应冲突类别（零写入）
P10 写 status / version+1 / updated_at
P11 追加一条 case_events
P12 追加一条 business_audit_events
P13 回填幂等结果快照
P14 COMMIT
```

**为什么 P7 必须在 P8 / P9 之前**：`observedVersion` 与状态判定都必须针对**锁定后的行**求值，否则两个并发请求会各自对旧快照通过校验，产生两次状态写入与两条历史。锁在幂等之后、业务判定之前，是 Slice 1 / Slice 2 已冻结的编排形状（幂等重放先于业务校验，业务校验先于写入）。

**为什么 P6 在 P5 之后**：授权必须先于重放，避免把历史结果返回给无权请求（Slice 1 冻结）。

### 6.4 效果（同一业务事务）

`PauseCase` 成功时，在同一 PostgreSQL 事务内且仅发生：

1. `cases.status`：`OPEN` → `PAUSED`。
2. `cases.version`：+1（严格递增一）。
3. `cases.updated_at`：置为当前时间。
4. 追加 **一条** `case_events`：事件类型表示「已暂停」，`actor_account_id` 为真实 actor，`metadata` 记录**结果状态**与**结果版本**（不得包含理由、正文或个人信息）。
5. 追加 **一条** `business_audit_events`：业务审计类型表示「已暂停」，`resource_type = 'CASE'`，`resource_id` = 目标 Case。
6. 幂等记录：`command_type = CASE_PAUSE`，结果快照 = 本次响应（状态码 + body）。

`ResumeCase` 成功时同构：`status` `PAUSED` → `OPEN`，`version` +1，事件 / 审计类型表示「已恢复」，幂等 `command_type = CASE_RESUME`。

**两者都不发生**：

- 不写 `phase`；不写 `is_primary`；不写 `family_id` / `created_by_person_id`。
- 不创建、不迁移、不取消任何 Schedule / Task / Notification / job。
- 不产生任何模型调用、检索、Memory、Artifact。
- 不删除、不覆盖任何历史行（`case_events` 是追加的）。

### 6.5 后置不变量

成功后必须成立：

1. `status` ∈ {`OPEN`, `PAUSED`}，且等于命令的目标状态。
2. `phase` 与命令前**逐字相同**。
3. `is_primary` 与命令前**逐字相同**。
4. 该 Family 中 `is_primary AND status <> 'CLOSED'` 的行数仍为 0 或 1（暂停不释放、不抢占主线槽位）。
5. `version` = 命令前 + 1；响应体中的 `version` 等于库内真值。
6. `case_events` 该 Case 的历史行数 + 1；旧行内容不变。
7. `business_audit_events` 新增恰好 1 行；旧行内容不变。
8. 该 Case 若为 `PAUSED`，则**不处于普通执行中**：不得进入 / 恢复普通执行，不得创建普通未来 Schedule（前向义务，§16）。

### 6.6 边界状态

| 源状态 | `PauseCase` | `ResumeCase` | 依据 |
|---|---|---|---|
| `OPEN` | **允许** → `PAUSED` | 拒绝（未暂停） | §6.6 第一行 |
| `PAUSED` | 拒绝（已暂停） | **允许** → `OPEN`（且需 primary） | §6.6 第二行 |
| `WAITING` | **不实现**（源状态不可达） | **不实现** | 见下 |
| `LOST_CONTACT` | 拒绝 | 拒绝 | §6.6 未批准该源状态；失联判定属 `MarkLostContact`（Phase 4） |
| `SAFETY_HOLD` | 拒绝 | 拒绝 | §5 不变量 20：不能被普通暂停 / 恢复覆盖 |
| `CLOSED` | 拒绝 | 拒绝 | `CLOSED` 是终态；`CloseCase` 未实现 |
| `phase = CLOSED` 而 `status <> CLOSED` | 拒绝 | 拒绝 | 防御性：不得对已进入关闭阶段的 Case 改服务状态 |

**`WAITING` 为什么不在本 Slice**：`WaitForInformation` 的必需条件是「必要 blocker 非空」，而 `Docs/V1技术设计.md` §7.2 没有 blocker 对象、§28.3 没有对应端点，因此 `WAITING` 在当前 runtime **不可达**。本 Slice 因此**不定义**「从 `WAITING` 暂停后恢复到哪个状态」——这是将来 `WaitForInformation` Slice 必须一起决定的事（§16 前向义务 1）。本 Slice 不新增 `previous_status` 之类的隐藏记忆列来掩盖这个问题。

### 6.7 `ResumeCase` 的 `Plan` / `Policy` 谓词（条件性，不伪造）

§6.6 对 `ResumeCase` 的必需条件写作「primary、授权、Safety、Policy、Plan 均重新有效」。当前 runtime 中 `Policy` 与 `Plan` 对象**不存在**。本 Spec 冻结为：

1. **`primary` 与「授权」**：本 Slice 真实执行（C12 / C4）。
2. **`Safety`**：本 Slice 以 `status` 为唯一载体执行（C10）。当前不存在独立 Safety State 对象，因此该谓词等价于「不是 `SAFETY_HOLD`」。
3. **`Policy` / `Plan`**：**条件性谓词**。对应对象不存在时，该谓词**不构成拒绝理由**（否则 `Resume` 在当前阶段永久不可用，V1-C18 不可实现）；对象落地后，`Resume` **必须**执行该检查，且必须以**显式修订本 Spec** 为前提（§16 前向义务 2）。
4. **禁止**三种做法：伪造 `plan_is_valid = true` 常量；新增空的 Plan / Policy 检查函数返回 `true`；在响应或审计中声称「已校验 Plan / Policy」。

### 6.8 与 Slice 7 `SwitchPrimaryCase` 的交互（不改变其已冻结契约）

1. 一个 `PAUSED` 的 Case **可以**被切换为 primary（Slice 7 Q15 已裁定，本 Slice 不推翻）：切换后它仍是 `PAUSED`，不会被隐式恢复。
2. 一个 `PAUSED` 的 primary **可以**被切换走（§29.4 的禁止项只有「当前 primary 不得 `SAFETY_HOLD`」与「目标不得 `CLOSED`」）。
3. **本 Slice 不向 `/switch-primary` 添加任何新的拒绝条件。** §29.4 的前置条件清单是封闭的；在本 Slice 中新增「目标不得 PAUSED」会让 Slice 7 的冻结语义发生静默变化，属越界。
4. 反过来，`SwitchPrimaryCase` **不得**改变 `status`；本 Slice 不要求也不允许它承担暂停 / 恢复。

---

## 6A. Invariants（硬不变量）

| # | 不变量 | 上游 |
|---|---|---|
| I-1 | `status` 只能通过 Domain Command 改变；本 Slice 只提供 `PauseCase` / `ResumeCase` 两条路径 | §6.6 首段、§23 |
| I-2 | `PauseCase` 的结果状态恰为 `PAUSED`；`ResumeCase` 的结果状态恰为 `OPEN` | §6.1、§6.6 |
| I-3 | 两条命令都**不写** `phase`；`phase` 前后逐字相同 | V1-C18 / §2.4、§6.1—6.2 |
| I-4 | 两条命令都**不写** `is_primary`；主线归属前后相同 | §8.1、§29.4（封闭清单） |
| I-5 | 暂停不释放 primary 槽位：`is_primary AND status <> 'CLOSED'` 的行数仍 ≤ 1 | §8.1、V1-C01 |
| I-6 | 成功命令使 `version` 严格 +1；重放不前进 | §8.6 |
| I-7 | `SAFETY_HOLD` 不能被 `PauseCase` / `ResumeCase` 覆盖，也不能被其产生或清除 | §5 不变量 20、V1-C25 |
| I-8 | `CLOSED` 是终态：不可暂停、不可恢复 | §6.6、V1-C13 |
| I-9 | 非 primary 的 Case 不可恢复；非 primary 的 Case 可以暂停 | §5 不变量 19、§6.6 统一规则 |
| I-10 | 两条命令都不产生 Schedule / Task / Notification / job / 模型调用 | §24—§26 未实现、V1-C24 |
| I-11 | 历史只追加：每次成功命令产生恰好一条 `case_events` 与一条 `business_audit_events`，旧行永不被覆盖 | §7.8 |
| I-12 | 暂停的历史可完整重建（N 次往返 → 2N 条状态事件），不接受「只保留最后一次」 | §7.8、V1-C23 |
| I-13 | 同一 `Idempotency-Key` + 同一 payload → 返回原结果，零新增写入；同 key 不同 payload → 冲突，零写入 | §8.5、V1-C28 |
| I-14 | 陈旧 `observedVersion` → 冲突，零写入 | §8.6 |
| I-15 | `PAUSED` 的 Case 不处于普通执行中；任何未来的普通推进 / Schedule 创建必须拒绝它 | §5 不变量 19、§6.6「暂停普通未来 schedule」 |
| I-16 | 跨家庭、无授权、目标不存在对外**不可区分**，统一 `CASE_NOT_FOUND` | §9、V1-C21、§37.2 |
| I-17 | AI / 模型 / Worker 不得执行这两条命令 | V1-C24、§23 |

---

## 7. Authorization / Visibility

1. **唯一授权入口**：复用 Slice 1 的 `authorize()` 与 `requireFamilyAction()` 适配器，新增两个 action（暂停、恢复）。**不得**新建 `authorizeCase()`、不得在 route 内自行构造 facts、不得旁路该入口。
2. **判定输入**：actor 的 membership 事实 + `families.created_by_person_id` 事实，在同一 RLS 事务内从数据库读取；客户端提供的 `case_id` 只是待验证参数。
3. **判定结果**：只有管理主体允许；其余 DENY。DENY 在该路由内**必须被覆盖为 `404 CASE_NOT_FOUND`**（与 Slice 2 的 `GET /cases/:id`、Slice 7 的切换同一手法），**不得**让 `NOT_FAMILY_MANAGER` 落到通用 `403`——否则「非管理主体 / 目标不存在 / 跨家庭」三种情形对外会分叉并泄露存在性。
4. **RLS 为第二道防线**：`cases` / `case_events` 已是 `ENABLE + FORCE ROW LEVEL SECURITY` + `family_id = app_family_id()`（Slice 2 冻结）。本 Slice 不新增 policy、不放宽 policy、不在 policy 里写 manager / purpose 断言。
5. **可见性不变**：本 Slice **不定义**谁能读到 `PAUSED` 状态；读能力仍由 Slice 2 的 `CASE_READ` / `CASE_LIST` 与管理主体判定决定。暂停 / 恢复**不扩大也不收缩**任何人的读权限。
6. **不新增 Purpose**：沿用现有 purpose 语义，不发明 `CASE_SERVICE_STATUS` 之类的第二个 purpose 维度。
7. **Guardian 边界**：guardian 关系不是 Family membership，不能作为「解析到目标 Family」的依据；Family 上下文未合法成立时沿用 Slice 1 的 Family 错误语义，**不得**被转换为 `CASE_NOT_FOUND`。

---

## 8. Consent / Compliance / Minor Policy

**本 Slice 不涉及。**

具体说明（避免顺手设计未来 Compliance 系统）：

1. **不新增数据类别**：暂停 / 恢复不收集任何新个人信息，不写理由、不写正文、不写设备信息。`case_events.metadata` 只允许结果状态与版本号。
2. **不新增 Consent purpose**：暂停不是新的处理目的，不需要新的同意；也不撤销任何既有同意。
3. **不改变监护人同意状态**：`guardian_consent_*` 与 `person_compliance_profiles` 不被读取、不被写入。
4. **不涉及未成年人模式 / 年龄带判定**：本命令的 actor 是管理主体，是否成年已由 Slice 1 的 Family 创建 / 管理主体判定覆盖；本 Slice 不重新判定 age band，也不引入 `MINOR_PROCESSING`。
5. **不涉及 Compliance Gate**：不调用 `evaluateCompliance()`，不读写 `compliance_feature_policies`，不产生 `generated_content_labels`。
6. **暂停不是「数据用途终止」**：`PAUSED` 不触发删除、不触发导出限制、不改变保留期。数据权利属 Phase 5。

---

## 9. Safety

1. **是否读 Safety**：**只读一个谓词** —— `cases.status = 'SAFETY_HOLD'`。不读 `risk_events`、不读支持资源、不做风险词检测。
2. **是否写 Safety**：**不写**。本 Slice 不产生、不解除、不修改任何安全状态。
3. **`SAFETY_HOLD` 如何影响本能力**：`SAFETY_HOLD` 的 Case **不可暂停、不可恢复**（§5 不变量 20）。该拒绝必须作为**独立冲突类别**返回，不得与「已暂停 / 已关闭」合并。
4. **是否允许普通命令绕开 Safety**：**不允许**。本 Slice 不提供任何「强制暂停 / 强制恢复」参数、header、角色或后门；没有 `force`、没有 `override`、没有 `adminBypass`。
5. **不实现完整 Safety runtime**：本 Slice 不建 `safety_states` / `risk_events` / `support_resources` 表，不实现 `EnterSafetyHold` / `ResolveRisk`，不产出支持内容。`SAFETY_HOLD` 在本 Slice 中是一个**可能已存在但当前不可产生**的状态值，守卫按 fail-closed 读取它。
6. **前向义务**：Safety Slice 落地时，`EnterSafetyHold` 必须能把**任意未结状态（含 `PAUSED`）**转入 `SAFETY_HOLD`，且 `ResolveRisk` 不得把 Case 静默恢复成 `OPEN` 或静默取消暂停（§16 前向义务 3）。

---

## 10. Data Ownership

1. **新增业务事实**：无新对象。本 Slice 只新增一种**现有对象的新合法行为**（`status` 的两次合法跃迁）与其历史。
2. **不改 `cases` 结构**：**不新增列**。明确禁止 `is_paused`、`paused_at`、`paused_by`、`previous_status`、`pause_reason`、`resume_reason`、`pause_count`、`service_state` 等列——理由与历史属事件 / 审计，不得压到当前行。
3. **需要 schema 变更的部分**（**Specify 阶段不写 migration**，此处只冻结范围）：
   - `cases` 的运行角色权限：Slice 2 只授予 `SELECT, INSERT`，本 Slice 需要**列级** `UPDATE (status, version, updated_at)`。**不得**升级为表级 `UPDATE`，**不得**修改 `002_case_core.sql`。
   - `case_events_event_type_check`：当前只允许 `'CASE_CREATED'`，需扩展为包含本 Slice 的两个事件类型，**不得**放宽为任意字符串。
   - `case_events_metadata_shape_check`：当前要求 metadata **恰为** `{primary, version}`；需扩展为按事件类型允许本 Slice 的形状，同时**保留** `CASE_CREATED` 的严格形状，**不得**删除该 CHECK。
   - `business_audit_events_event_type_check`：需新增两个审计类型；`resource_type = 'CASE'` 已在白名单内，**不需**扩展。
   - `idempotency_keys_command_type_check`：需新增 `CASE_PAUSE` / `CASE_RESUME`；不得改既有七个命令类型的语义。
4. **只消费不写的表**：`families`（读 creator 事实）、`family_members`（读 membership 事实）、`persons`、`accounts`（只读）。
5. **migration 编号**：必须在 Implement 时从**当时真实 merged main** 读取，不得硬编码 `004`（Slice 2 / Slice 7 都可能先合并并占用编号）。

---

## 11. API / Command Surface

只冻结业务需要的 contract；字段命名、envelope、OpenAPI 细节属 Plan。

| Method | Path | 语义 | 请求业务内容 | 必需 header |
|---|---|---|---|---|
| `POST` | `/api/v1/cases/:id/pause` | 把目标 Case 从 `OPEN` 置为 `PAUSED` | **无业务字段**（仅路径参数 + 期望版本） | `Authorization`、`Idempotency-Key` |
| `POST` | `/api/v1/cases/:id/resume` | 把目标 Case 从 `PAUSED` 置为 `OPEN` | **无业务字段**（仅路径参数 + 期望版本） | `Authorization`、`Idempotency-Key` |

冻结项：

1. **路径与动词**：来自 §28.3，不得改为 `PATCH /cases/:id` 或 `PUT /cases/:id/status`。
2. **请求体**：两条命令都**不携带业务内容**。期望版本的传输位置（`If-Match` header 或 body 字段）由 Plan 决定，但语义冻结为「必须携带调用方观测到的 `version`」。
3. **响应体**：返回目标 Case 的**真实结果表示**（至少含 `id`、`status`、`phase`、`is_primary`、`version`），形状与 Slice 2 既有 Case 表示保持一致；不得返回 Family 内其他 Case 的数据。
4. **契约面收窄**：本 Slice 只新增这 **2 个** operation；当前 OpenAPI 中 Case 相关 operation 数量从 Slice 2 的 3 个变为 5 个（若 Slice 7 先合并则为 6 个），必须与 Slice 7 §18 的合并顺序协调（见 §18.2）。
5. **不得新增的端点**：`/cases/current`、`/cases/:id/status`、`/cases/:id/service-state`、`/cases/:id/pause-history`、批量暂停、`/families/:id/pause-all` 一律禁止。

---

## 12. Idempotency / Concurrency / Transaction

### 12.1 幂等

1. **键的来源**：`Idempotency-Key` HTTP header，8—128，复用 Slice 1 的 `readIdempotencyKey()`。**不得**新增 body 字段。
2. **command_type**：`CASE_PAUSE` / `CASE_RESUME`（两个独立类型）。
3. **canonical payload**：至少包含目标 Case 标识与期望版本；**不得**包含时间戳、客户端自造 id 或任何非确定性输入。哈希算法复用 Slice 1 的 `hashPayload` 形状。
4. **重放**：相同 key + 相同 payload → 返回**原状态码与原响应体**，**零新增** `case_events` / `business_audit_events` / `version` 变化。
5. **冲突**：相同 key + 不同 payload → 409 幂等冲突，**零写入**。
6. **重放优先于业务状态判定**：一个已成功暂停的请求被重放时，即使 Case 现在是 `PAUSED`（本会触发「已暂停」冲突），也必须返回原成功结果 —— 这是 §8.5「重复相同请求返回原结果」的必然要求。
7. **跨命令不共享键**：`CASE_PAUSE` 的键不能复用于 `CASE_RESUME`；同 key 跨 command_type 不是冲突，是两个独立命名空间（沿用 Slice 1 的 scope 定义）。
8. **失败不留痕**：任何 4xx / 5xx 结果 MUST 整体回滚，**不得**留下幂等预留行或半成品快照。因此「被 409 拒绝后，用同一 key 重新提交修正后的请求」是允许的；不得把失败当成已占用该 key。

### 12.2 并发

| 场景 | 必须的结果 |
|---|---|
| 两个相同 key 并发 | 由事务级 advisory lock 串行化：恰好一次执行，另一次重放原结果；`version` 只 +1；事件只 +1 |
| 两个不同 key、都针对 `OPEN` 的并发暂停 | 由 Case 行锁串行化：先到者成功；后到者重读后发现 `version` 已变（陈旧视图）或 `status` 已为 `PAUSED`（状态冲突），**零写入**；绝不产生两条 `CASE_PAUSED` |
| 暂停与恢复并发 | 行锁串行化；后到者依重读后的真实状态判定，**不得**对旧快照判定 |
| 暂停与切换主问题并发 | 二者锁不同对象（Case 行 vs Family 行）。切换只检查「当前 primary 不得 `SAFETY_HOLD`、目标不得 `CLOSED`」，与 `OPEN → PAUSED` 不冲突；**不得**引入跨命令的新拒绝条件（§6.8） |
| 暂停与未来关闭并发 | 关闭（未实现）落地后必须锁同一 Case 行；本 Slice 只要求「不可对 `CLOSED` 写入」 |

### 12.3 事务边界

```text
BEGIN
  set_family_context(family)
  read case (RLS)                -> 404 if not visible
  authorize()                     -> 404 if denied
  idempotency reserve/replay      -> replay returns; mismatch 409
  SELECT ... FROM cases WHERE id = $1 FOR UPDATE   -- Case 行锁
  re-read status / phase / is_primary / version
  version check                   -> 409 stale
  domain preconditions            -> 409 conflict
  UPDATE cases SET status, version = version + 1, updated_at = now()
  INSERT case_events
  INSERT business_audit_events
  idempotency complete
COMMIT
```

1. **锁对象**：目标 `cases` 行的 `FOR UPDATE`。**不复用** `lockFamilyForPrimaryDecision()` —— 该锁的语义是「primary 决策串行化」，用它来串行化服务状态会让同一 Family 下不同 Case 的暂停互相阻塞，并把两个不变量耦合在一个锁上。
2. **不得**在事务内做任何外部调用（模型、通知、HTTP）。
3. **不得**在事务内创建 job（本 Slice 不产生 job）。
4. **失败即整体回滚**：任何一步抛错，`status` / `version` / 事件 / 审计 / 幂等记录都不得留下部分结果。

---

## 13. Audit / Events

| 层次 | 载体 | 本 Slice 的要求 |
|---|---|---|
| **领域历史** | `case_events` | 每次成功命令追加**恰好一条**：暂停事件 / 恢复事件。`metadata` 记录**结果状态**与**结果版本**。追加-only，永不 UPDATE / DELETE。必须能按 Case 重建完整往返序列（`OPEN→PAUSED→OPEN→…`） |
| **业务审计** | `business_audit_events` | 每次成功命令追加**恰好一条**：审计类型表示暂停 / 恢复，`resource_type = 'CASE'`，`resource_id` = 目标 Case，actor 为真实账号。不得把审计当访问日志（读操作不写审计） |
| **不得新建** | — | 不得新增第二套审计表、事件总线、outbox 或 `case_status_history` 表 |

1. **什么不能覆盖**：任何既有 `case_events` / `business_audit_events` 行都不得被 UPDATE 或 DELETE；同一 Case 的第 N 次暂停不得覆盖第 N-1 次。
2. **事件与审计的区别**：`case_events` 是 Case 的领域历史（重建业务时线）；`business_audit_events` 是跨对象的统一业务审计（合规 / 追责）。二者都写，且都在同一事务内。
3. **metadata 的隐私边界**：只允许状态与版本这类枚举 / 数字；**禁止**写入理由、备注、家庭成员姓名、正文、IP、UA。
4. **枚举字面量**：具体字符串由 Plan 在 Slice 2 已冻结的词汇表内决定，**不得**引入与 `CASE_CREATED` 不一致的命名风格，**不得**把两个方向合并成一个事件类型。

---

## 14. Failure Semantics

只冻结语义类别与 HTTP 类别；具体字段名 / code 字面量属 Plan（但 `CASE_NOT_FOUND` 必须复用 Slice 2 已冻结的字面量）。

| 类别 | HTTP | 触发 | 必须保证 |
|---|---|---|---|
| 未认证 | 401 | 无有效会话 | 不透露任何 Case 信息 |
| 当前 Family 未找到 | 404 | Slice 1 语义 NONE | 沿用既有 code，不新造 |
| 当前 Family 歧义 | 409 | Slice 1 语义 AMBIGUOUS | 沿用既有 code |
| 目标不可见 | 404 `CASE_NOT_FOUND` | Case 不存在 / 跨 Family / actor 非管理主体 | 三种情形**响应体逐字相同**；不得含 `family_id`、`status`、`phase`、`is_primary`、creator |
| 陈旧视图 | 409 | `observedVersion` ≠ 当前 `version` | 零写入；响应不得回显当前 `version` 之外的其他状态字段 |
| 状态冲突：已暂停 | 409 | `PauseCase` 于 `PAUSED` | 零写入 |
| 状态冲突：未暂停 | 409 | `ResumeCase` 于非 `PAUSED` | 零写入 |
| 状态冲突：非主线 | 409 | `ResumeCase` 且 `is_primary = false` | 零写入 |
| 状态冲突：已关闭 | 409 | 任一命令于 `CLOSED`（或 `phase = CLOSED`） | 零写入 |
| 安全状态冲突 | 409 | 任一命令于 `SAFETY_HOLD` | 零写入；不得被普通命令清除 |
| 状态冲突：失联 | 409 | 任一命令于 `LOST_CONTACT` | 零写入 |
| 状态冲突：其他未批准源状态 | 409 | `PauseCase` 于 `WAITING` 或任何非 `OPEN` / 非上述具名状态（fail-closed） | 零写入；不得被当成「已暂停」或「成功」 |
| 幂等冲突 | 409 | 同 key 不同 payload | 零写入 |
| 请求格式错误 | 422 | 缺失 `Idempotency-Key` / 长度越界 / 版本字段类型错误 / body 含未知字段 | 零写入 |
| 系统失败 | 500 | 数据库错误、连接失败、CHECK 违反、唯一索引冲突 | 整体回滚；**不得**伪装成功；**不得**把 23505 当正常分支 |

**Existence leakage**：本 Slice 不得通过状态码、错误 code、响应时间差或响应体字段区分「Case 不存在」「跨 Family」「无权限」。`PAUSED` / `SAFETY_HOLD` / `CLOSED` 等状态信息**只对已证明有权**的 actor 暴露（即 C4 通过之后）。

---

## 15. Requirements

- **FR-001** [UPSTREAM: §28.3] 系统 MUST 暴露 `POST /api/v1/cases/:id/pause`，且该 operation 的路径与动词不得改变。
- **FR-002** [UPSTREAM: §28.3] 系统 MUST 暴露 `POST /api/v1/cases/:id/resume`，且该 operation 的路径与动词不得改变。
- **FR-003** [UPSTREAM: §6.6 第一行] `PauseCase` MUST 只在源 `status = 'OPEN'` 时成功，结果 `status` MUST 恰为 `'PAUSED'`。
- **FR-004** [UPSTREAM: §6.6 第二行] `ResumeCase` MUST 只在源 `status = 'PAUSED'` 时成功，结果 `status` MUST 恰为 `'OPEN'`。
- **FR-005** [UPSTREAM: §6.6 第一行 + 统一规则] `PauseCase` MUST NOT 要求 `is_primary = true`；非 primary 的 Case MUST 可被暂停。
- **FR-006** [UPSTREAM: §5 不变量 19 + §6.6 统一规则] `ResumeCase` MUST 要求 `is_primary = true`；非 primary 的 `PAUSED` Case MUST 被拒绝且零写入。
- **FR-007** [UPSTREAM: §2.4 / §6.1—6.2 / V1-C18] 两条命令 MUST NOT 写 `cases.phase`；成功后 `phase` MUST 与命令前逐字相同。
- **FR-008** [UPSTREAM: §8.1 / §6.8] 两条命令 MUST NOT 写 `cases.is_primary`；暂停 MUST NOT 释放或抢占 primary 槽位。
- **FR-009** [UPSTREAM: §8.6] 成功命令 MUST 使 `version` 严格 +1 并更新 `updated_at`；重放 MUST NOT 使 `version` 前进。
- **FR-010** [UPSTREAM: §9 / Slice 1] 两条命令 MUST 经统一 `authorize()` 入口判定，且只允许该 Family 的 V1 管理主体；MUST NOT 新建第二个授权入口或第二套 manager 判定。
- **FR-011** [UPSTREAM: §9 / §37.2 / V1-C21] Case 不存在、跨 Family、非管理主体三种情形 MUST 返回逐字相同的 `404 CASE_NOT_FOUND`；MUST NOT 落到通用 `403`。
- **FR-012** [UPSTREAM: §8.5 / V1-C28] 两条命令 MUST 通过 `Idempotency-Key` header 携带幂等键（8—128）；MUST NOT 新增 body 字段。
- **FR-013** [UPSTREAM: §8.5] 相同 key + 相同 canonical payload MUST 返回原状态码与原响应体，且 MUST NOT 新增任何业务写入。
- **FR-014** [UPSTREAM: §8.5] 相同 key + 不同 payload MUST 返回冲突且零写入。
- **FR-015** [UPSTREAM: §8.6] 请求 MUST 携带调用方观测到的 `version`；与库内当前值不一致 MUST 返回冲突且零写入。
- **FR-016** [UPSTREAM: §5 不变量 17 / §8.5] 并发同 key MUST 由幂等锁串行化为一次执行 + 一次重放；并发不同 key MUST 由 Case 行锁串行化，且 MUST NOT 产生两条状态事件。
- **FR-017** [UPSTREAM: §7.8] 每次成功命令 MUST 在同一事务内追加恰好一条 `case_events` 与一条 `business_audit_events`；历史 MUST NOT 被覆盖。
- **FR-018** [UPSTREAM: §5 不变量 20 / V1-C25] 源 `status = 'SAFETY_HOLD'` 时两条命令 MUST 被拒绝，且 MUST 以独立冲突类别返回；MUST NOT 提供任何强制 / 绕过参数。
- **FR-019** [UPSTREAM: §6.6 / V1-C13] 源 `status = 'CLOSED'`（或 `phase = 'CLOSED'`）时两条命令 MUST 被拒绝且零写入。
- **FR-020** [UPSTREAM: §6.6 未列 `LOST_CONTACT`] 源 `status = 'LOST_CONTACT'` 时两条命令 MUST 被拒绝且零写入。
- **FR-021** [UPSTREAM: §24—§26 未实现 / V1-C24] 两条命令 MUST NOT 创建 / 迁移 / 取消任何 Schedule、Task、Notification 或 job，MUST NOT 触发任何模型调用。
- **FR-022** [UPSTREAM: §6.6「暂停普通未来 schedule」/ §5 不变量 19] 系统 MUST 冻结后置不变量：`PAUSED` 的 Case 不处于普通执行中，任何未来的普通推进与普通 Schedule 创建 MUST 拒绝它；本 Slice MUST NOT 伪造该抑制逻辑。
- **FR-023** [UPSTREAM: §7.2 / Slice 2] 本 Slice MUST NOT 新增 `cases` 列、MUST NOT 新增业务表；schema 变更 MUST 限于 CHECK 白名单扩展与列级 `UPDATE` 授权。
- **FR-024** [UPSTREAM: §8.1 / U04] 系统 MUST NOT 新增第二真相源（`/cases/current`、`is_paused` 列、`families.current_case_id`、列表排序伪装）；暂停后的真实状态 MUST 只能从 `cases.status` 读出。
- **FR-025** [UPSTREAM: V1-C24 / §23] AI、模型与 Worker MUST NOT 调用这两条命令；MUST NOT 存在自动暂停 / 自动恢复路径。
- **FR-026** [UPSTREAM: V1-C27] 所有失败 MUST 返回真实类别；MUST NOT 把失败、冲突或回滚伪装成成功；任一失败 MUST NOT 留下部分写入。
- **FR-027** [UPSTREAM: Slice 2 FR-018 的精确收窄] 本 Slice MUST 把 Slice 2 的越界路由断言从「禁止 `/pause`、`/resume`」精确收窄为「仅放行本 Slice 的这两个端点」，其余禁止项（`/cases/current`、`/close`、`/recurrences`、`/messages`、`/assessments`、`/participants`、`/scene`、`/problem-formulations`、`/evidence`、`/statements`、`/observations`）MUST 全部保留。
- **FR-028** [UPSTREAM: §6.6 只批准两行转换] 本 Slice MUST NOT 实现 `WAITING`、`LOST_CONTACT` 的写入，MUST NOT 定义「从 `WAITING` 暂停后恢复到哪里」，MUST NOT 新增 `previous_status` 类隐藏记忆列。

**Invented requirement check**：以上 28 条全部可追溯到 `Upstream Traceability` 表中的行；无一条为「实现方便」而设。

---

## 16. Downstream Contract（前向义务，本轮不实现）

以下义务由本 Spec 冻结；后续 Slice **必须**遵守，不得以「与本能力无关」为由跳过。

1. **前向义务（`WaitForInformation` Slice）**：`WAITING` 一旦可达，`PauseCase` / `ResumeCase` MUST 被**显式重新冻结**，明确「从 `WAITING` 暂停后恢复到哪个状态」。**不得**靠 `phase` 推断、**不得**用隐藏列悄悄记录，**不得**让恢复静默把 `WAITING` 变成 `OPEN`。
2. **前向义务（Phase 4 Plan / Policy）**：`Plan` / `Policy` 对象落地时，`ResumeCase` MUST 扩展为检查「当前有效 Plan / Policy」，并且必须**先显式修订本 Spec**；不得在实现里静默追加拒绝条件。
3. **前向义务（Safety Slice）**：`EnterSafetyHold` MUST 能把任意未结状态（含 `PAUSED`）转入 `SAFETY_HOLD`；`ResolveRisk` MUST NOT 静默把 Case 恢复为 `OPEN`，也 MUST NOT 静默取消暂停。`SAFETY_HOLD` 的解除 MUST 只经 `ResolveRisk`。
4. **前向义务（Phase 4 Schedule / Notification）**：普通 Schedule 创建 MUST 拒绝 `status <> 'OPEN'` 的 Case；`ResumeCase` MUST NOT 补发过期提醒；暂停期间不得发送普通提醒。这些逻辑属于 Phase 4 的实现，但**拒绝条件由本 Spec 冻结**。
5. **前向义务（Closure Slice）**：`CloseCase` 落地时 MUST 允许从 `PAUSED`（及 `OPEN` / `WAITING` 等允许状态）关闭，并在同一事务内处理 `is_primary`（Slice 7 §13.10 的同类义务）；MUST NOT 因为 Case 处于暂停而拒绝用户退出（V1-C18「用户可以…退出」）。
6. **前向义务（Phase / Status 后续命令）**：任何未来的推进命令（`ConfirmProblemFormulation` / `ConfirmGoal` / `ActivatePlan` / `OpenReview` 等）MUST 把 `status <> 'OPEN'` 作为拒绝条件，**不得**只检查 primary。

---

## 17. Dependencies / Implement Gate

### 17.1 Contract dependency（可用于 Specify / Plan 的冻结合同）

| 依赖 | 现状（2026-11-07） | 提供什么 |
|---|---|---|
| Slice 1 — Family / Person / Account / 成员 / Compliance / `authorize()` / `withRlsTransaction` / RLS / `Idempotency-Key` header / `idempotency_keys` / `business_audit_events` / current-family 解析 | **已 merge main**（`origin/main` = `ee9d07e`） | 授权、隔离、幂等、审计、Family 错误语义 |
| Slice 2 — `cases` 9 列 / `case_events` / `cases_one_primary_open_per_family` / `version` / `CASE_CREATE` 幂等类型 / Case 管理主体 / 事件与审计 CHECK 白名单 / Family 锁原语 / `CASE_NOT_FOUND` 错误字面量与 `ERROR_MAP` 登记 | **合同与代码在 `feat/002-case-core`（`d3c729b`），未 merge main** | 状态与阶段词汇、锁与串行化口径、事件 / 审计 / 幂等词汇、错误映射、真实 migration 约束 |

### 17.2 Planning dependency（不存在则 Plan 无法准确完成）

| 依赖 | 现状 | 用途 |
|---|---|---|
| Slice 2 的 `plan.md` / `data-model.md` / `contracts/**` | 在 `feat/002-case-core` 上可读 | 幂等半提交模式、锁顺序、事件 / 审计 payload、错误映射 |
| Slice 2 的真实 migration 约束（`GRANT SELECT, INSERT ON cases, case_events`、`case_events_event_type_check`、`case_events_metadata_shape_check`、`business_audit_events_event_type_check`、`idempotency_keys_command_type_check`、`cases` 9 列全等断言） | 在 `feat/002-case-core` 上可读 | 决定 migration 增量范围；不做会写出违反既有 CHECK / 缺 UPDATE 权限的实现 |
| `ERROR_MAP` 的真实内容（main 上无 `CASE_*`，未登记 code 回落 500） | main + 002 分支可读 | 新错误码必须登记，否则 500 |
| 下一个可用 migration 编号 | 必须在 Implement 时从**当时真实 merged main** 读取 | 不得硬编码 `004` |
| `tests/integration/cases-scope.test.ts` / `openapi-cases.test.ts` 的真实断言 | 在 `feat/002-case-core` 上可读 | 决定收窄的具体写法 |

### 17.3 Implement hard blocker（只有满足后才能写代码）

```text
IMPLEMENT BLOCKED BY: Slice 2（specs/002-case-core）尚未 closeout 并 merge main
```

具体事实（不是推断）：

1. `origin/main` = `ee9d07e`，其上 `db/migrations/` 只有 `001_initial_schema.sql`，没有 `cases` / `case_events` / `case_status` / `case_phase`。
2. `specs/002-case-core/tasks.md`（`d3c729b`）的 **T088—T100 仍全部 `[ ]`**（87 `[x]` / 13 `[ ]`）。因此「实现已推进」不能等同于「Slice 2 已完成」。
3. `origin/feat/002-case-core` = `d3c729b`，相对 `origin/main` 为 **44 ahead / 0 behind**，分支已含 `readIdempotencyKey()` 的 header 传输，但**未 merge main**。
4. 因此 `origin/main` 上不存在本 Slice 必须消费的 `cases` / `case_events` / `version` / `is_primary` / 事件与审计白名单。
5. `WAITING` 与 `Plan` / `Policy` 在本 Slice 内不是阻断，因为本 Spec 已把它们显式排除或条件化（§6.6 / §6.7）。

> 该阻断是**程序性**的，不是语义性的。Spec 可以独立冻结；Implement Gate 在 Slice 2 合并后自动打开。打开前必须重新核对 Slice 2 是否改变了 `status` / `phase` / `version` / `is_primary` / 事件词汇 / 锁原语 / `Idempotency-Key` 合同 / `ERROR_MAP`；若改变，本 Spec 必须显式复核并记录差异，不得静默适配。

### 17.4 Late E2E dependency（不阻塞核心开发，但阻塞最终端到端收口）

- V1-C18 后半句「普通提醒必须随状态和授权停止」——需 Phase 4 的 Schedule / Notification。
- V1-X04 中「暂停、退出」的完整旅程验收——需 Plan / Task / Review 与 U15 的 `PAUSE` 分支。
- V1-C29 的 U01—U20 完整旅程（暂停只是其中一段）。
- Phase 5 的数据权利与导出（暂停历史是否进入导出由该 Slice 决定）。

### 17.5 Non-dependency（明确不依赖，不得按编号自动建立）

- Slice 3（Evidence）、Slice 4（Participant）、005 / 006（身份绑定）：本 Slice 不读、不写、不等待。
- Slice 7（`SwitchPrimaryCase`）：**不依赖其运行时**（本 Slice 可不实现切换而独立成立）；只承担契约一致性约束（§6.8）与合并顺序协调（§18.2）。
- Assessment / Scene / Node Manifest / Digital Use / 目标清单 / 手机合约 / 角色扮演。
- AI、RAG、Memory、Context Builder、pg-boss、Notification、Phoenix。
- Safety State 写入、Referral、CloseCase、Recurrence、Outcome / Closure。
- 微信小程序 / 运营后台 UI。
- `compliance_feature_policies` / PIPIA / 生成内容标识。

---

## 18. Known Reconciliation With Existing Slices

以下是**已核对的真实代码 / 契约形状**，不是猜测。它们不是需求冲突，也不是允许「改测试让实现通过」；Plan 必须逐条给出增量方案。

1. **越界路由断言**：`tests/integration/cases-scope.test.ts` 的 `FORBIDDEN_ROUTE_FRAGMENTS` 包含 `/pause` 与 `/resume`，并对禁止片段断言不出现在路由表。本 Slice 必须把它**精确收窄**为「仅放行 `POST /api/v1/cases/:id/pause` 与 `POST /api/v1/cases/:id/resume`」，其余禁止项（`/cases/current`、`/close`、`/recurrences`、`/messages`、`/assessments`、`/participants`、`/scene`、`/problem-formulations`、`/evidence`、`/statements`、`/observations`）全部保留。
2. **OpenAPI 操作数断言**：`tests/integration/openapi-cases.test.ts` 断言「恰好三个 Case operations」。本 Slice 必须把它收窄为「恰好五个」（Slice 2 的 3 个 + 本 Slice 的 2 个）；**若 Slice 7 先合并**，则应为「恰好六个」。这是一个**合并顺序依赖**，必须在 Implement 时以真实 main 为准重新计算，不得硬编码数字。
3. **`cases` 权限**：`002_case_core.sql` 只授予 `SELECT, INSERT ON cases, case_events`。本 Slice 需要更新 `cases.status` / `version` / `updated_at`，必须由**新 migration** 增加**列级** `UPDATE (status, version, updated_at)`，不得升级为表级 UPDATE，不得修改 002 文件。**注意**：若 Slice 7 先合并，它已授予 `UPDATE (is_primary, version, updated_at)`；两个列级 GRANT 可以并存，本 Slice 不得删除或替换 Slice 7 的 GRANT。
4. **`cases` 列集合**：`tests/db/cases-schema.test.ts` 对 `cases` 做 9 列全等断言。本 Slice 不得新增任何列。
5. **`case_events_event_type_check`**：当前只允许 `'CASE_CREATED'`。必须由新 migration 扩展为包含本 Slice 的两个事件类型，不得放宽为任意字符串；**若 Slice 7 先合并**，必须在其已扩展的白名单上追加，不得覆盖。
6. **`case_events_metadata_shape_check`**：当前要求 metadata **恰为** `{primary, version}`。必须扩展为按事件类型允许本 Slice 的形状，同时**保留** `CASE_CREATED` 的严格形状；若 Slice 7 已扩展过该 CHECK，必须在其形状上继续追加，不得删除该 CHECK、不得放宽成「任意 JSON」。
7. **`business_audit_events_event_type_check`**：必须新增本 Slice 的审计类型；`resource_type = 'CASE'` 已在白名单内，无需扩展。
8. **`idempotency_keys_command_type_check`**：必须新增 `CASE_PAUSE` / `CASE_RESUME`；不得改既有命令类型的语义；若 Slice 7 已追加 `CASE_SWITCH_PRIMARY`，必须在其基础上追加。
9. **`authorize()` Action 联合**：Slice 2 冻结了 `CASE_CREATE` / `CASE_LIST` / `CASE_READ` 与 `decideCaseAction()` 的 fail-closed 形状；本 Slice 只新增两个 action，不得新建 `authorizeCase()`，不得改变 `MANAGER_ACTIONS` / purpose 语义。
10. **`ERROR_MAP` 回落 500**：main 上 `ERROR_MAP` 不含任何 `CASE_*`；`toHttpError()` 对未登记 code 返回 500。Slice 2 已登记 `CASE_NOT_FOUND: 404` 与 `CASE_ACCESS_DENIED: 403`。本 Slice 的新冲突码**必须显式登记**，否则会把 409 变成 500 —— 这是最容易漏的一处。
11. **错误映射陷阱**：`ERROR_MAP` 把 `NOT_FAMILY_MANAGER` 映射为 `403`。本 Slice 的路由 MUST 在路由内把 `authorize()` 的 DENY **覆盖**为 `404 CASE_NOT_FOUND`（同一 `message`），与 Slice 2 / Slice 7 一致；否则存在性会泄露。
12. **锁原语**：`packages/domain/src/cases.ts` 只有 `lockFamilyForPrimaryDecision()` 与 `existsCurrentPrimary()`，**没有** Case 行锁助手。本 Slice 需要新增一个 Case 行 `FOR UPDATE` 读取助手（与 `getCaseById` 同族），不得修改既有两个函数、不得把 Family 锁挪作他用。
13. **Slice 2 文档状态不一致**：`specs/002-case-core/spec.md` 头部仍写 `Status: Draft`。本 Slice **不修复** Slice 2 文档，也不把该不一致当作 Slice 2 未实现的证据；以 contracts + 分支代码 + §17.3 的任务事实为准。
14. **与 Slice 7 的同族命令一致性**：Slice 7 冻结了 `CASE_CLOSED` 作为「目标已关闭」的错误码、`CASE_ALREADY_PRIMARY` 作为「已是 primary」的冲突类别。本 Slice 的同类冲突应当**复用同一命名风格与同一语义**，不得为「已关闭」再造第二个 code。

---

## 19. Key Entities（逻辑约束，不是 DDL）

### 19.1 `cases`（已存在，本 Slice 只增量写三个字段）

1. `status`：`OPEN` ↔ `PAUSED` 的两个合法跃迁由本 Slice 拥有。
2. `version`：成功命令必须前进一版；重放不前进。
3. `updated_at`：成功命令必须更新；不得用于业务判断。
4. `id` / `family_id` / `created_by_person_id` / `phase` / `is_primary`：只读，不因本 Slice 改变。
5. 禁止新增：`is_paused`、`paused_at`、`paused_by`、`previous_status`、`pause_reason`、`resume_reason`、`pause_count`、`service_state`。

### 19.2 服务状态历史（语义实体）

- 一次暂停 / 恢复 = 一个不可变事实：Case、Family、actor、从哪个状态到哪个状态、发生时间、结果版本。
- 必须能按 Case 重建完整往返序列；不得只保留「最后一次」。
- 具体承载（`case_events` + `business_audit_events`）由 Plan 在既有基础设施内决定，不得新建第二套历史表。

### 19.3 幂等记录（已存在基础设施）

- 新增 `CASE_PAUSE` / `CASE_RESUME` 两个命令类型；沿用 Slice 1 的 scope + payload hash + 结果快照语义。
- 必须能区分「重放」与「同 key 不同 payload」。
- 键通过 `Idempotency-Key` header 传递；不得新增 body 字段。

### 19.4 明确不存在于本 Slice 的对象

`case_status_history`、`safety_states`、`risk_events`、`support_resources`、`referrals`、`case_followup_schedules`、`notifications`、`notification_attempts`、`plan_versions`、`goals`、`intervention_instances`、`tasks`、`checkins`、`reviews`、`problem_formulations`、`assertions`、`observations`、`dialogue_messages`、`case_participants`、`scene_node_states`、`compliance_feature_policies`、`generated_content_labels`、`ai_runs`。

---

## Acceptance Scenarios

### Happy path

1. **首次暂停** — **Given** Family F 有 `status = OPEN` 的 Case C，actor 为 F 的管理主体，**When** 调用 `POST /api/v1/cases/C/pause` 并携带 `Idempotency-Key` 与 C 的当前 `version`，**Then** C 的 `status` 变为 `PAUSED`、`phase` 逐字不变、`is_primary` 不变、`version` +1；响应真实反映新状态；`GET /api/v1/cases` 与 `GET /api/v1/cases/:id` 立即显示 `PAUSED`。**Upstream**: V1-C18、§2.4、§6.6、§28.3
2. **恢复** — **Given** C 为 `PAUSED` 且为 primary，**When** 调用 `POST /api/v1/cases/C/resume` 携带新的 `Idempotency-Key` 与当前 `version`，**Then** `status` 变为 `OPEN`、`phase` 与 `is_primary` 不变、`version` +1。**Upstream**: V1-C18、§5 不变量 19、§6.6
3. **往返与历史** — **Given** C 经历 `OPEN→PAUSED→OPEN→PAUSED`，**When** 读取 C 的 `case_events`，**Then** 恰好存在 4 条状态事件且时间序正确，旧行内容未被覆盖，三次响应中的 `version` 严格递增。**Upstream**: §7.8、V1-C23
4. **阶段保持（`PAUSED + EXECUTION`）** — **Given** C 处于 `phase = EXECUTION`（由受控夹具构造），**When** 暂停成功，**Then** 组合恰为 `PAUSED + EXECUTION`，不出现 `phase` 回退或 `status`/`phase` 互推。**Upstream**: §2.4、§6.2
5. **非 primary 的候选 Case 可暂停** — **Given** Family F 已有 primary A，另有候选 B（`status = OPEN`、`is_primary = false`），**When** 暂停 B，**Then** 成功；A 仍是唯一 primary；B 变为 `PAUSED` 且仍非 primary。**Upstream**: §6.6 第一行未要求 primary、§8.1

### Negative / unauthorized

6. **非管理主体** — **Given** actor 是 F 的普通成员但不是管理主体，**When** 调用暂停 / 恢复，**Then** 返回 `404 CASE_NOT_FOUND`，响应体与「目标不存在」逐字相同，且零写入（`status` / `version` / 事件 / 审计均不变）。**Upstream**: §9、V1-C21、§37.2
7. **跨 Family** — **Given** Case C 属于 Family F2，actor 是 F1 的管理主体，**When** 调用 `POST /api/v1/cases/C/pause`，**Then** `404 CASE_NOT_FOUND`，零写入，且响应不含 F2 的任何字段。**Upstream**: §37.2
8. **目标不存在** — **Given** 一个随机 UUID，**When** 暂停，**Then** `404 CASE_NOT_FOUND`，与第 6 / 7 条不可区分。**Upstream**: §9
9. **恢复非 primary** — **Given** C 为 `PAUSED` 但 `is_primary = false`，**When** 恢复，**Then** 409「非主线」类别，零写入。**Upstream**: §5 不变量 19、§6.6 统一规则
10. **Guardian 非成员** — **Given** actor 与目标 Person 有 guardian 关系但不是 F 的成员，**When** 调用，**Then** 沿用 Slice 1 的 Family 上下文失败语义（不得被转换为 `CASE_NOT_FOUND`），零写入。**Upstream**: §9、Slice 1

### Boundary / validation

11. **对已暂停的 Case 再次暂停（不同 key）** — **Then** 409「已暂停」类别，零写入，不产生第二条 `CASE_PAUSED`。**Upstream**: §6.6
12. **对 `OPEN` 的 Case 恢复** — **Then** 409「未暂停」类别，零写入。**Upstream**: §6.6
13. **`SAFETY_HOLD` 上暂停 / 恢复** — **Given** C 的 `status = SAFETY_HOLD`（受控夹具构造），**When** 调用任一命令（含携带任何额外字段的尝试），**Then** 409「安全状态」独立类别，零写入；`SAFETY_HOLD` 保持不变；不存在任何 `force` / `override` 参数使其成功。**Upstream**: §5 不变量 20、V1-C25
14. **`CLOSED` 上暂停 / 恢复** — **Then** 409「已关闭」类别，零写入。**Upstream**: §6.6、V1-C13
15. **`LOST_CONTACT` / `WAITING` 上暂停** — **Given** Case 的 `status` 被受控夹具置为 `LOST_CONTACT` 或 `WAITING`（本 Slice 无写入路径），**When** 暂停 / 恢复，**Then** 409 状态冲突（`LOST_CONTACT` 报「失联」、`WAITING` 报「其他未批准源状态」），零写入，且**不得**被误报为「已暂停」或成功。**Upstream**: §6.6（未批准该源状态）、fail-closed 原则
16. **陈旧版本** — **Given** 请求携带的 `observedVersion` 落后一版，**Then** 409「陈旧视图」类别，零写入，且响应不泄露当前 `status`。**Upstream**: §8.6
17. **缺失 / 非法 `Idempotency-Key`** — **Then** 422，零写入，且不进入业务判定。**Upstream**: §8.5、Slice 1 合同
18. **请求体含未知字段** — **Then** 422（strict schema），零写入。**Upstream**: Slice 1 `z.strictObject` 基线

### Concurrency / replay

19. **相同 key 重放** — **Given** 一次成功暂停，**When** 用同一 key 与同一 payload 再次提交，**Then** 返回与原响应逐字相同的状态码与 body，`version` 不再前进，`case_events` / `business_audit_events` 不新增行。**Upstream**: §8.5、V1-C28
20. **同 key 不同 payload** — **Then** 409 幂等冲突，零写入。**Upstream**: §8.5
21. **同 key 并发** — **Given** 两个并发的相同请求，**Then** 恰好一次执行、一次重放；`version` +1；状态事件 +1。**Upstream**: §5 不变量 17
22. **不同 key 并发暂停** — **Given** 两个并发但 key 不同的暂停请求针对同一 `OPEN` Case，**Then** 恰好一次成功，另一次得到 409（陈旧视图或已暂停）；`version` 只 +1；`CASE_PAUSED` 只有一条。**Upstream**: §5 不变量 17、§8.6
23. **原子回滚** — **Given** 审计写入被强制失败（受控故障注入），**When** 暂停执行，**Then** `status` / `version` / `case_events` / 幂等记录全部回滚，接口返回 500 且不伪装成功。**Upstream**: V1-C27、§29 事务纪律

### Cross-context / negative space

24. **暂停不释放主线槽位** — **Given** C 是唯一 primary 且被暂停，**When** 尝试创建第二个 Case，**Then** 新 Case 仍被创建为非 primary（`cases_one_primary_open_per_family` 未被违反，且不会因暂停而出现第二个 primary）。**Upstream**: §8.1、V1-C01
25. **暂停不改变切换契约（负空间）** — **Given** 本 Slice 只新增 `pause` / `resume` 两个 operation，**When** 对比改动前后的 `/switch-primary` 契约与代码，**Then** 该端点的前置条件、拒绝类别与响应形状**逐字未变**，本 Slice **未**新增任何「目标不得 `PAUSED`」之类的拒绝条件。**Upstream**: Slice 7 Q15、§29.4 封闭清单。**注**：`PAUSED` 的 primary 被切走后仍保持 `PAUSED` 的运行时验证依赖 Slice 7 的 runtime，属 **Late E2E**（§17.4），不得用其缺失否定本 Slice 的核心验收。
26. **负空间：无副作用** — **Given** 一次成功暂停与一次成功恢复，**When** 检查数据库，**Then** 不存在新增的 schedule / task / notification / job / plan / goal / formulation 行，`phase` 与 `is_primary` 无变化，`cases` 列集合仍为 9 列，且不存在 `/cases/current` 等第二真相源路由。**Upstream**: §7.2、§8.1、FR-023 / FR-024

---

## Acceptance Evidence

| Acceptance item | Verification type | Required evidence |
|---|---|---|
| 1—5（happy path） | integration | 针对真实 PostgreSQL 的 HTTP 级测试：断言响应状态、响应体字段、库内 `status` / `phase` / `is_primary` / `version` 真值 |
| 4（`PAUSED + EXECUTION`） | integration + 受控夹具 | 直接构造 `phase = EXECUTION` 的 Case（本 Slice 无 Phase 命令），断言组合成立 |
| 6—8（不可区分 404） | integration | 三种情形的响应 body 逐字相同断言；并断言零写入 |
| 9—10（非主线 / Guardian） | integration | 409 / Family 语义断言 + 零写入 |
| 11—16（状态与版本冲突） | integration | 每种冲突类别独立断言（不得合并成一个 code），零写入 |
| 17—18（传输校验） | integration | 422 + 未进入业务判定（无幂等记录、无事件） |
| 19—22（幂等与并发） | integration + 并发测试 | 真实并发（Promise.all / 多连接）断言 `version` 与事件计数 |
| 23（原子回滚） | integration + 故障注入 | 注入审计写入失败，断言全量回滚 + 500 |
| 24—25（主线与切换交互） | integration | 唯一索引未被违反；切换后 `status` 仍为 `PAUSED` |
| 26（负空间） | db + static | `information_schema` 列集合断言；禁止表 / 禁止路由静态扫描；`guard:static` |
| 全量 | CI | `typecheck` / `guard:static` / `vitest tests/domain` / `tests/db` / `tests/integration` / `openapi:check` 全绿，`0 failed` / `0 skipped` |
| 治理 | governance | `node .specify/scripts/validate-governance.mjs` PASS |

> 本 Slice **不要求** E2E（U04 页面）与真实平台证据；这些属 Late E2E Gate（§17.4），必须在最终收口阶段补齐，不得用其缺失否定本 Slice 的核心验收。

---

## 20. Success Criteria

- **SC-001**：一个 Family 的管理主体能真实暂停并恢复一个 Case，且 `phase` 与 `is_primary` 在两次操作前后完全不变。
- **SC-002**：`PAUSED` 不再是不可达状态：U04 所需的六个状态中，`OPEN` 与 `PAUSED` 均真实可产生、可读取、可验收。
- **SC-003**：所有失败路径返回真实类别，且零部分写入；不存在把冲突 / 失败伪装成成功的路径。
- **SC-004**：重放与并发不产生重复状态事件，`version` 严格单调。
- **SC-005**：`SAFETY_HOLD` / `CLOSED` 不能被普通命令覆盖，且该拒绝是独立可区分的业务类别。
- **SC-006**：本 Slice 未新增任何 `cases` 列、未新增业务表、未新增第二真相源、未新增第二套授权 / 审计 / 幂等框架。

---

## 21. Clarifications

**Q1 — 暂停是否要求 Case 是 primary？**
**RESOLVED — 不要求。** 依据：§6.6 的 `OPEN/WAITING → PauseCase` 行不含 primary 条件；而同节统一规则把 primary 守门明确列为「适用于 Resume、…」，**未**列 Pause。因此非 primary 的候选 Case 可被暂停。本判定不是「宽松」，而是投影上游的不对称。

**Q2 — 恢复是否要求 Case 是 primary？**
**RESOLVED — 要求。** 依据：§5 不变量 19「只有当前 primary Case 可以进入/恢复普通执行」+ §6.6 统一规则把 Resume 列入 primary 守门清单。非 primary 的 `PAUSED` Case 只能先被切换为 primary 才能恢复。

**Q3 — 从 `WAITING` 暂停后恢复到哪个状态？**
**RESOLVED — 本 Slice 不定义，因为 `WAITING` 不可达。** 依据：`WaitForInformation` 需要「必要 blocker 非空」，而 §7.2 无 blocker 对象、§28.3 无对应端点。本 Slice 只实现 `OPEN ↔ PAUSED`，并在 §16 前向义务 1 中冻结「`WAITING` 可达时必须重新冻结」。**明确拒绝**用 `previous_status` 隐藏列或 `phase` 推断来「顺手解决」这个未来问题。

**Q4 — 暂停 / 恢复是否改变 `version`？**
**RESOLVED — 改变，严格 +1。** 依据：§8.6 把 Case 列为使用 `version` 的关键聚合，且陈旧视图必须被拒绝；状态跃迁是写操作，不前进版本就无法拒绝陈旧写入。

**Q5 — 是否要求用户提供暂停理由？**
**RESOLVED — 不要求，也不接受。** 依据：§6.6 只要求「有权用户明确请求」，未要求理由；新增必填理由属**发明产品规则**，新增可选理由则会把个人信息写进事件 metadata。本 Slice 的命令**没有**业务字段；将来如上游要求理由，须显式修订 Docs 后重新冻结。

**Q6 — 「交付条件要求」这个第二个触发来源是否实现？**
**RESOLVED — 不实现。** 依据：§6.6 的必需条件写作「有权用户明确请求**或**交付条件要求」，但「交付条件」在 V1 中没有定义对象、没有判定规则、没有运营角色（V1-C34 / V1-C35 禁止虚构人工能力）。本 Slice 只有用户显式命令一种产生路径；系统 / 运营自动暂停明确为非目标。

**Q7 — 暂停是否要停止已存在的提醒 / 任务？**
**RESOLVED — 现在不存在这些对象，因此不实现，但冻结前向义务。** 依据：§6.6「暂停普通未来 schedule」、V1-C18 后半句。当前 runtime 没有 `case_followup_schedules` / `notifications` / `tasks`；伪造「已取消 N 条提醒」会产生假能力。Phase 4 必须按 §16 前向义务 4 执行。

**Q8 — `ResumeCase` 的「Plan 重新有效」怎么处理？**
**RESOLVED — 条件性谓词，当前不生效，且不得伪造。** 依据：Plan 属 Phase 4，当前不存在；若按「不存在即拒绝」实现，`Resume` 永久不可用，V1-C18 不可实现。因此冻结为：对象存在时必须检查，且以显式修订本 Spec 为前提（§6.7 / §16 前向义务 2）。**禁止**用返回 `true` 的空检查冒充已实现。

**Q9 — 暂停是否释放 primary 槽位，让家庭可以开第二条主线？**
**RESOLVED — 不释放。** 依据：§8.1 的唯一性定义是 `is_primary AND status <> 'CLOSED'`；`PAUSED` 不是 `CLOSED`。且产品上「暂停」不是「退出」（§2.13「Case 已关闭 ≠ 问题改善」同理：暂停 ≠ 结束）。若暂停能释放槽位，家庭就能靠暂停绕过「一个阶段只解决一个当前主要问题」（§2.1）。

**Q10 — 暂停后能否切换主线？切换后暂停状态是否保留？**
**RESOLVED — 可以切换，状态保留。** 依据：Slice 7 Q15 已裁定「目标处于 `WAITING` / `PAUSED` / `LOST_CONTACT` 时允许切换且状态保持不变」；§29.4 的禁止项只有「当前 primary 不得 `SAFETY_HOLD`」与「目标不得 `CLOSED`」。本 Slice **不得**向 `/switch-primary` 添加新拒绝条件（§6.8）。

**Q11 — 是否需要记录「谁暂停的」？**
**RESOLVED — 是，但只通过事件的 actor 字段。** 依据：`case_events.actor_account_id` 与 `business_audit_events` 的既有 actor 列已承载该事实；不得在 `cases` 上新增 `paused_by` 列（历史会被覆盖）。

**Q12 — `SAFETY_HOLD` 的拒绝要不要对外区分「这是安全状态」？**
**RESOLVED — 要，作为独立冲突类别。** 依据：§6.6 的 `SAFETY_HOLD` 是独立业务状态，§28.11 U19 要求用户能看到 Safety 状态；把「安全状态」与「已暂停 / 已关闭」合并会让客户端无法呈现正确的支持路径。该信息只对已证明有权（C4 通过）的 actor 返回。

**Q13 — 暂停 / 恢复是否要写 OpenAPI 与 typed contract？**
**RESOLVED — 要。** 依据：§27A 的 Zod/OpenAPI typed contract 是 V1 基线；Slice 2 已建立 Case operation 的 OpenAPI 生成 / 校验流程，本 Slice 必须在其上新增两个 operation，不得手改 generated artifact。

**No blocking product ambiguity remains.**

---

## 22. Assumptions

**已由文档推导（非新增语义）**

- 「当前 Family」由 Slice 1 的 current-family 解析给出（NONE / RESOLVED / AMBIGUOUS），本 Slice 不重新定义。
- 「管理主体」= 创建 Family 的 ADULT Person（Slice 1 / 2 冻结）。
- `status` 与 `phase` 正交、独立存储、不可互推（§2.4 / §6.1 / §6.2）。
- 「未结」= `status != CLOSED`（Slice 2 冻结口径）。
- 事件与审计必须在同一事务内；`case_events` 追加-only（§7.8）。
- 幂等键通过 `Idempotency-Key` header 传递，是 Slice 1 已冻结的合同。
- 陈旧视图拒绝依据 §8.6，是本 Slice 对既有约束的直接应用，不是新增规则。

**无上游明文，本轮显式标注（不得当成已批准需求）**

- **A-1 期望版本的传输形态**：`If-Match` header 或 body 字段由 Plan 决定；语义已冻结为「必须携带调用方观测到的 `version`」。
- **A-2 错误码字面量**：除必须复用 `CASE_NOT_FOUND` 外，各冲突类别的 code 字符串由 Plan 决定；**语义类别与 HTTP 类别不得改变，不得把多个类别合并成一个 code**。
- **A-3 事件 / 审计枚举字面量**：由 Plan 在 Slice 2 已冻结词汇表内扩展，不得引入第二套命名风格。
- **A-4 响应 envelope**：与 Slice 2 的 `CaseResponse` 保持一致；具体字段裁剪由 Plan 决定，但必须含 `id` / `status` / `phase` / `is_primary` / `version`。
- **A-5 `case_events.metadata` 的键名**：由 Plan 决定，但必须只含状态 / 版本类标量，且必须能与 `CASE_CREATED` 的形状在同一 CHECK 中共存。
- **A-6 Case 行锁助手的命名与位置**：由 Plan 决定（应在 `packages/domain`，与 `getCaseById` 同族）；不得修改既有 `lockFamilyForPrimaryDecision()`。

---

## 23. Open Questions

**NONE**

**Residual blockers**：无**语义**阻断。唯一阻断是程序性的：Slice 2 未 closeout、未 merge main（见 §17.3）。Spec 可冻结，Implement Gate 未打开。

---

## 24. Change Log

| 日期 | 变更 | 说明 |
|---|---|---|
| 2026-11-07 | 初版 Specify / Clarify（本轮） | 基于 `Docs/V1产品需求.md` v3.7、`Docs/V1技术设计.md` v3.12；核对 001—007 真实分支 / SHA / runtime / 任务状态后选定本 Slice；冻结 `OPEN ↔ PAUSED` 两向语义、求值顺序、并发与事务边界、前向义务 |
