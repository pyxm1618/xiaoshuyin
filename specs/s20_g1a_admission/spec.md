# Slice 20 G1a Admission — Revision 4 Frozen Artifact 准入执行需求规格

> Repository: `pyxm1618/xiaoshuyin`
>
> Feature directory: `specs/s20_g1a_admission`
>
> Target PR: `#112` — `admit/020-embedding-provider-adapter-foundation`
>
> V1 Phase: Phase 3 — 专业知识与 AI（本规格仅覆盖 G1a 治理准入，不覆盖 Phase 3 运行时实现）
>
> 本规格性质: **GOVERNANCE ADMISSION ONLY**。不实现 Embedding Adapter、不调用 Provider、不产生产品运行时变更。
>
> 本规格的输入冻结基线（生成本规格时现场读取的 Remote Truth）：
>
> - `origin/main` = `fa7a68457ed75e3318efcfbe49dd31f5d4aab100`
> - `plan/020-embedding-provider-adapter-foundation` HEAD = `6b50f7456d800e02cbe74222b9c8f4b765026e9b`
> - `spec.md` = `76c10f4fc81907cb1dcb37f5d522ec7086efef5b`
> - `plan.md` = `b723883dd94c7f497c385b87a539edf2e2324c00`
> - `checklist.md` = `a0be3cee368dfcacb362079ab5d571004a1b826d`
> - `tasks.md` = `27921133cd0af7cf13e7e26b259f088e115862b4`
> - PR #112 = `OPEN` / `mergedAt: null` / head `974d730ef29267d003811da96310f4614abc2fac` / base `main` / `MERGEABLE` / changedFiles `4` / unresolved review threads `1`

## Upstream Traceability

| Upstream ID / Section | Source | What this slice executes |
|---|---|---|
| §13.3 Embedding Adapter | `Docs/V1技术设计.md` | 该章节要求的 Embedding Adapter 契约（timeout/retry、model/version、output_type、dense dimension、sparse payload parsing、telemetry、error normalization、cost record）属于 Slice 20 的**后续**实现对象；本规格只准入其 Frozen 规划权威，不实现其中任何一项。 |
| §20 embedding / retrieval | `Docs/V1技术设计.md` | `qwen3.7-text-embedding` 与 `qwen3-rerank` 属于 Phase 3 候选，必须经 Eval 与 pinned version；本规格不锁定候选、不执行 Eval。 |
| §38 Phase 3：专业知识与 AI | `Docs/V1技术设计.md` | 确认 020 能力属 Phase 3 规划范围；本 G1a 仅完成治理准入门，不进入 Phase 3 运行时交付。 |
| Frozen Planning Freeze `6b50f745` | `plan/020-embedding-provider-adapter-foundation` | G1a admission 的唯一权威来源；四个 artifact 的内容与语义在本轮不得被重新设计。 |
| Plan AI 1 Revision 4 FINAL PASS | Slice 20 规划记录 | 授权 Revision 4 Spec 内容为冻结权威。 |
| Plan AI 2 Revision 4 reconciliation FINAL PASS | Slice 20 规划记录 | 授权四个 artifact 之间的身份一致性。 |
| Audit 1 FINAL PASS | Slice 20 Audit 1 记录 | 授权将同一批 artifact 作为准入候选。 |

**Blocking rule**：本规格只能追溯上述已批准来源。任何无法追溯到上述来源的新增行为必须标记 `NEEDS UPSTREAM DECISION`，不得执行。

**Authority 不变性**：`Docs/总产品需求.md`、`Docs/V1产品需求.md`、`Docs/总体技术架构.md`、`Docs/V1技术设计.md` 在本 G1a 中必须保持 **0 变更**。若执行中发现需要修改 Authority Docs，必须停止，不得顺带修改。

---

# 1. 组件定位

## 1.1 核心职责

本组件负责将 Revision 4 四个 Frozen Planning artifact 以 byte-exact 方式准入到 PR #112，并在全部门禁通过后完成 G1a merge。

## 1.2 核心输入

1. **Planning Freeze 引用**：来自 `origin/plan/020-embedding-provider-adapter-foundation`，内容为 HEAD `6b50f745…` 下的四个 artifact（spec / plan / checklist / tasks）。
2. **G1a 任务指令**：来自 Repository Owner / 上游流程，内容为本次准入的允许范围、验证命令清单、STOP 边界。
3. **Remote Truth 快照**：来自 GitHub Remote，内容为 `origin/main` HEAD、admission 分支 HEAD、PR #112 元数据、review thread 状态、CI check 状态。
4. **既有 review finding**：来自 PR #112 review thread，内容为 `Preserve the native HTTP response's output envelope.`（P2）。
5. **既有 PR body（Revision 3 版本）**：来自 PR #112 description，内容为待替换的旧身份描述。

## 1.3 核心输出

1. **四个 byte-exact artifact 提交**：提交到 `admit/020-embedding-provider-adapter-foundation`，目标为 PR #112；内容与 Frozen blob 逐字节一致。
2. **G1a 验证证据集**：输出六项命令的真实退出码与计数，以及 Revision 4 coverage identity 的机械核验结果。
3. **Remote read-back 报告**：输出 push 后的 PR Head、changed files、四个 remote blob、unresolved thread、check 状态。
4. **Revision 4 PR body**：更新 PR #112 description，记录 Revision 4 与三个 FINAL PASS 结论。
5. **Review thread 回复与 resolution 记录**：在原 thread 内回复 finding 处置结论并记录 resolve 时的 Head。
6. **Merge 结果与 post-merge 证据**：输出 PR #112 的 MERGED 状态、merge commit、新 `origin/main` SHA 与四个 blob 在 main 上的存在性。
7. **最终状态块**：输出 `SLICE 20 G1a FINAL PASS` 或 `BLOCKED` / `NOT MERGED` 的机械结论。

## 1.4 职责边界

本组件**不负责**以下事项：

1. **不重新设计任何文档**：不编辑 Spec/Plan/Checklist/Tasks 语义，不修正文案，不"优化" Checklist，不修改 Tasks 内容。
2. **不实现产品能力**：不创建 Adapter 实现、不调用 Provider、不写产品代码、不新增迁移、不改 `apps/**`、`packages/**`、`db/**`。
3. **不改治理登记表**：不修改 `.specify/implementation-ownership.json`、`.specify/change-bindings/**`、Rule 8 或任何 registry。
4. **不修改 Authority Docs**：`Docs/**` 必须 0 变更。
5. **不改验证器与测试**：不修改 `.specify/scripts/**`、`scripts/**`、测试、快照、期望值以取得 PASS。
6. **不创建新 PR / 新分支**：只使用 PR #112 与既有 admission 分支。
7. **不改写历史**：不 rebase、不 force-push、不 amend 已推送提交、不删除分支。
8. **不进入 G1b**：完成 G1a 后立即 STOP；不创建 G1b 分支/PR，不启动 Adapter 实现，不执行 G2 或 Audit 2。
9. **不把准入写成产品实现**：PR body、thread 回复与最终报告不得声称产品 READY、Adapter 已实现或 Provider 已验证。

---

# 2. 领域术语

**G1a Admission**
: 将已通过 Plan AI 1、Plan AI 2 与 Audit 1 的 Frozen Planning artifact 以 byte-exact 方式准入到目标 PR 并完成合并的治理门；它不包含任何产品实现。

**Frozen Artifact**
: 由 Planning Freeze HEAD 唯一确定、以 Git blob SHA 标识、内容不得被手工改写的四个规划文档；本切片的四个文件为 `spec.md`、`plan.md`、`checklist.md`、`tasks.md`。

**Planning Freeze**
: 规划分支上被批准为唯一权威来源的 Git 提交；本切片的 Planning Freeze HEAD 为 `6b50f7456d800e02cbe74222b9c8f4b765026e9b`。

**Byte-exact Match**
: 本地文件内容与远端 Frozen blob 在 Git 对象层面完全一致，表现为 blob SHA 完全相等；任何格式、换行、字符差异均视为不匹配。

**Remote Truth**
: 直接从 GitHub Remote 读取到的分支 HEAD、文件 blob、PR 元数据、review thread 与 check 状态；任务提示中给出的值只能用于定位，不能替代现场读取。

**Revision 4**
: 通过 Plan AI 1 FINAL PASS、Plan AI 2 reconciliation FINAL PASS 与 Audit 1 FINAL PASS 的当前 Frozen Spec/Plan/Checklist/Tasks 版本；旧 Revision 3 不得作为准入依据。

**Coverage Identity**
: 四个 Frozen artifact 内部编号集合的一致性与完整度，机械表现为 `020.FR` 69/69、`020.AS` 39/39、`020.NS` 42/42、`020.C20` 23/23、`020.EVC` 10/10，且集合差集为空。

**HTTP_OUTPUT_WRAPPED**
: 020 Frozen Spec 规定的 Provider 响应契约，要求严格原生 HTTP 响应包裹，只允许 `output.embeddings` 承载向量结果；不接受顶层 `embeddings` 作为有效输入。

**Admission Branch**
: 既有分支 `admit/020-embedding-provider-adapter-foundation`；PR #112 的唯一 Head 来源，不得替换为新分支。

**G1a Required Checks**
: 目标分支保护所要求、必须在**新 Head** 上通过的全部 check；旧 Head 的结论不构成新 Head 的证据。

**Review Thread Resolution**
: 在 GitHub review thread 内先发布处置回复，再将该 thread 标记为 resolved 的动作；顺序不可颠倒。

**Production Delta**
: 相对 `origin/main` 的任何非四个 artifact 的文件变更，尤其包括 `apps/**`、`packages/**`、`db/**`、`scripts/**`、`.specify/**`、`Docs/**`、`tests/**`、依赖清单、环境文件与 CI 配置。

**STOP Boundary**
: 触发后必须终止本轮执行、不得继续 commit/push/merge、不得以部分成功替代整体结论的硬边界。

**BLOCKED**
: 因冻结基线漂移、范围违规、验证失败、门禁不满足或证据缺失而终止的结论；BLOCKED 不等于 PASS，也不等于 FAIL 之外的"可接受"状态。

---

# 3. 角色与边界

## 3.1 核心角色

- **G1a Admission Developer AI**：本规格的执行主体，负责 Remote Truth 核验、byte-exact 搬运、验证执行、推送、PR 元数据更新、thread 处置、门禁判定与报告；不得重新设计。
- **Repository Owner**：授权 G1a 准入范围并最终接受 merge 结果；不参与内容改写。
- **Plan AI 1**：Revision 4 Spec 的冻结作者；本轮只作为既有权威来源，不参与执行。
- **Plan AI 2**：Revision 4 reconciliation 与 Audit 1 的既有完成者；本轮只提供已 PASS 的事实，不参与执行。
- **Audit 1**：已对 Revision 4 完成对抗式审计并 PASS；本轮不重新审计，只引用其结论。
- **PR Reviewer**：提出 `Preserve the native HTTP response's output envelope.` finding 的 review 方；本轮以其原 thread 为处置对象。

## 3.2 外部系统

- **GitHub Remote `pyxm1618/xiaoshuyin`**：提供分支、blob、PR、review thread、check 与 merge 的权威状态。
- **Local Git Repository**：执行 fetch、restore、commit、push 并计算 blob 身份。
- **Governance Validators（`.specify/scripts`）**：执行 governance 与 change-governance 校验及自测，返回计数与退出码。
- **Static Guard（`scripts/guard-static.mjs`）**：执行静态守卫与合成夹具自测，返回计数与退出码。
- **GitHub CI**：在新 Head 上运行 required checks 并返回逐项结论。

## 3.3 交互上下文

```plantuml
@startuml
left to right direction
actor "Repository Owner" as RO
actor "G1a Admission Developer AI" as DEV
actor "Plan AI 1 / Plan AI 2" as PLAN
actor "PR Reviewer" as REV
rectangle "Slice 20 G1a\nAdmission Executor" as G1A
cloud "GitHub Remote\n(pyxm1618/xiaoshuyin)" as GH
component "Governance Validators" as GV
component "Static Guard" as SG
component "GitHub CI" as CI

PLAN --> G1A : 提供 Revision 4 Frozen artifacts 与 FINAL PASS 事实
RO --> DEV : 授权 G1a 准入范围
DEV --> G1A : 发起准入执行
G1A --> GH : 读取 Remote Truth / 推送四个 artifact / 更新 PR body / 回复 thread / merge
GH --> G1A : 返回 Head、blob、PR 状态、thread 状态、check 结果
G1A --> GV : 执行六项治理验证
GV --> G1A : 返回退出码与计数
G1A --> SG : 执行静态守卫与自测
SG --> G1A : 返回退出码与夹具计数
G1A --> CI : 触发并读取新 Head required checks
CI --> G1A : 返回 PASS/FAIL
G1A --> REV : 在原 thread 回复 finding 处置
REV --> G1A : 确认或保持 unresolved
@enduml
```

---

# 4. DFX 约束

## 4.1 性能

1. 六项 G1a 验证命令必须在同一个连续执行会话内全部完成，并逐项返回退出码；不得以"等待超时"作为 PASS。
2. 单条验证命令的执行上限为 **15 分钟**；超时结论必须记为 `BLOCKED`，不得记为 PASS。
3. 全部验证证据的时间戳必须**晚于**最终 artifact 提交时间；早于该提交的旧 PASS 证据无效。

## 4.2 可靠性

1. 执行必须整体成功或整体阻断：任一必需步骤失败时，禁止继续后续写操作（push 之后发现失败则禁止 merge）。
2. 重复执行验证只允许追加证据，不允许改变四个 artifact 的内容或语义。
3. 所有门禁判定必须基于**本轮**读取的状态；禁止以缓存、记忆或上一轮结论替代。
4. 任何"部分成功"（例如 3/4 blob 匹配、5/6 命令通过）必须判定为 `BLOCKED`，不得判定为 PASS。

## 4.3 安全性

1. 禁止 force-push、rebase、history rewrite、branch deletion 与 PR 替换。
2. 禁止绕过 required checks、禁止 admin merge、禁止强制 merge。
3. 禁止修改 `.specify/implementation-ownership.json`、`.specify/change-bindings/**`、`Docs/**` 与任何 Authority 输入。
4. 禁止为取得 PASS 而修改验证器、测试、快照、夹具或期望值。
5. 全流程必须可审计：每条结论必须绑定其读取时的 Head SHA 与命令退出码。

## 4.4 可维护性

1. 每条验证结论必须记录：命令原文、执行时 Head SHA、执行时间、退出码、关键计数。
2. Coverage identity 必须记录五组比值与两个契约存在性结论，供独立复算。
3. Remote read-back 必须记录 PR Head、changed files 数量、四个 remote blob、unresolved thread 数量与各 check 状态。
4. 最终报告必须包含 Previous Head、Final Head、四个 blob、thread 状态、CI 状态、merge 状态与新 main SHA。

## 4.5 兼容性

1. 若 admission 分支落后于 `origin/main`，必须使用**普通 merge** 集成 main；禁止 rebase 与 force-push。
2. 不得改变 PR 编号、base 分支与 head 分支名。
3. 不得改变四个 artifact 的相对路径；路径必须为 `specs/020-embedding-provider-adapter-foundation/{spec,plan,checklist,tasks}.md`。
4. 不得引入与 Slice 19 或其他历史切片相关的文件变更。

---

# 5. 核心能力

## 5.1 Remote Truth 读取与冻结核验

### 5.1.1 业务规则

1. **现场重读原则**：`G1A-FR-001` The G1a Admission Executor shall 在任何写操作之前，直接从 GitHub Remote 重新读取全部 Remote Truth；任务提示中的 SHA 只用于定位。验收条件：执行开始时已有一次新的 Remote 读取记录 → 记录包含 main、planning HEAD、四个 blob、PR 元数据与 thread 数。
2. **读取字段完整**：`G1A-FR-002` When 读取 Remote Truth，the G1a Admission Executor shall 记录：`origin/main` HEAD、Planning 分支 HEAD、四个 artifact blob SHA、PR #112 的 state / merged / base / head / mergeable / changedFiles、unresolved review thread 数量。验收条件：任一字段缺失 → 不得进入搬运阶段。
3. **main 前进处理**：`G1A-FR-003` If `origin/main` 已不等于 `fa7a68457ed75e3318efcfbe49dd31f5d4aab100`，the G1a Admission Executor shall 记录新的 main SHA 并仅允许通过普通 merge 继续，且仍然要求 Planning HEAD 与四个 blob 不变。验收条件：main 前进但 planning/blobs 未变 → 允许 normal merge；main 未变 → 直接继续。
4. **冻结漂移即阻断**：`G1A-FR-004` If Planning Freeze HEAD 不等于 `6b50f7456d800e02cbe74222b9c8f4b765026e9b` 或四个 blob 中任一不等于预期值，then the G1a Admission Executor shall 立即停止并输出 `BLOCKED_FROZEN_AUTHORITY_DRIFT`，不得修改分支或 PR。验收条件：任一 blob 漂移 → 无 commit、无 push、无 thread resolve。
5. **PR 状态前置**：`G1A-FR-005` While PR #112 不处于 `OPEN` 或已 `MERGED`，the G1a Admission Executor shall 停止并输出 `BLOCKED_PR_STATE`。验收条件：PR 已合并 → 不执行任何写操作。
6. **基线身份记录**：`G1A-FR-006` The G1a Admission Executor shall 记录更新前 PR Head `974d730ef29267d003811da96310f4614abc2fac` 与 unresolved thread 数量 `1` 作为准入基线。验收条件：最终报告包含该 Previous Head。
7. **落后 main 的集成方式**：`G1A-FR-007` Where admission 分支落后于 `origin/main`，the G1a Admission Executor shall 使用普通 merge 提交集成 main；禁止 rebase、force-push、改写历史、创建新分支或新 PR。验收条件：分支历史中不存在被重写的 commit；PR Head 仍指向原 admission 分支。

### 5.1.2 交互流程

```plantuml
@startuml
actor "G1a Admission Developer AI" as DEV
participant "G1a Admission Executor" as G1A
participant "GitHub Remote" as GH

DEV -> G1A : 请求开始 G1a 准入
G1A -> GH : 读取 main / planning 分支 / 四个 blob
GH --> G1A : 返回 HEAD 与 blob SHA
G1A -> GH : 读取 PR #112 元数据与 review thread
GH --> G1A : 返回 state / head / mergeable / thread 数
G1A --> DEV : 冻结基线判定（MATCH 或 BLOCKED_FROZEN_AUTHORITY_DRIFT）
@enduml
```

### 5.1.3 异常场景

1. **Planning HEAD 漂移**
   a. 触发条件：Planning 分支 HEAD 不同于 `6b50f745…`。
   b. 系统行为：立即停止，不 fetch 后自动"取最新"，不执行 restore/commit/push。
   c. 用户感知：`BLOCKED_FROZEN_AUTHORITY_DRIFT`，附实际 HEAD 与预期 HEAD。
2. **任一 blob 漂移**
   a. 触发条件：四个 blob 中至少一个 SHA 不匹配预期。
   b. 系统行为：停止并逐项列出实际/预期差异。
   c. 用户感知：`BLOCKED_FROZEN_AUTHORITY_DRIFT`。
3. **PR 已合并或关闭**
   a. 触发条件：PR #112 状态非 `OPEN`。
   b. 系统行为：不创建替代 PR，不推送。
   c. 用户感知：`BLOCKED_PR_STATE`。
4. **Remote 读取失败**
   a. 触发条件：GitHub 读取返回错误或超时。
   b. 系统行为：重试次数必须有界；仍失败则终止，不以本地缓存值替代。
   c. 用户感知：`BLOCKED_REMOTE_UNREACHABLE`。

## 5.2 Frozen Artifact byte-exact 搬运与 4-file diff 约束

### 5.2.1 业务规则

1. **唯一来源**：`G1A-FR-008` When 更新四个 artifact，the G1a Admission Executor shall 只从 `origin/plan/020-embedding-provider-adapter-foundation`（HEAD `6b50f745…`）以仓库原生 restore 机制取内容。验收条件：提交前四个本地 blob 与远端 Frozen blob 全等。
2. **禁止人工改写**：`G1A-FR-009` The G1a Admission Executor shall 禁止对四个 artifact 进行手工编辑、重排、重打、格式化或语义调整。验收条件：不存在编辑动作产生的 diff；diff 仅表现为 blob 身份替换。
3. **逐个 blob 复算**：`G1A-FR-010` When restore 完成，the G1a Admission Executor shall 对每个文件复算 Git blob SHA，并要求与 `76c10f4f…` / `b723883d…` / `a0be3cee…` / `27921133…` 精确相等。验收条件：四项全部 `MATCH`。
4. **不匹配即停止**：`G1A-FR-011` If 任一 blob 不匹配，then the G1a Admission Executor shall 在 commit 前停止。验收条件：不产生提交、不推送。
5. **只暂存四个路径**：`G1A-FR-012` The G1a Admission Executor shall 只暂存四个 artifact 路径，不得暂存工作区其他变更。验收条件：staged 路径集合等于四文件集合。
6. **diff 精确为四文件**：`G1A-FR-013` While 相对 `origin/main` 评估 admission diff，the G1a Admission Executor shall 要求 changed file 集合精确等于四个 artifact 路径。验收条件：`changed_files = 4` 且集合完全一致。
7. **第五个文件即范围违规**：`G1A-FR-014` If changed file 数量大于 4 或出现任何第五个路径，then the G1a Admission Executor shall 在 push 前输出 `ADMISSION_SCOPE_VIOLATION` 并停止。验收条件：无 push。
8. **Production Delta 为零**：`G1A-FR-015` The G1a Admission Executor shall 要求 Production file 变更数为 `0`、Authority Docs 变更数为 `0`。验收条件：read-back 报告中两项均为 0。
9. **禁止项（治理文件）**：`G1A-FR-016` The G1a Admission Executor shall 禁止在 diff 中出现 `.specify/implementation-ownership.json`、`scripts/guard-static.mjs`、`.specify/change-bindings/**`、`Docs/**`、`apps/**`、`packages/**`、`db/**`、`tests/**`、`package.json`、`bun.lock*`、环境文件、CI 配置、`docker-compose*`。验收条件：任一出现 → `ADMISSION_SCOPE_VIOLATION`。
10. **禁止项（历史切片）**：`G1A-FR-017` The G1a Admission Executor shall 禁止 Slice 19 或其他历史切片文件进入本 PR。验收条件：diff 中不存在 `specs/019-*` 或其他切片路径。

### 5.2.2 交互流程

```plantuml
@startuml
actor "G1a Admission Developer AI" as DEV
participant "G1a Admission Executor" as G1A
participant "Local Git Repository" as GIT
participant "GitHub Remote" as GH

DEV -> G1A : 请求 byte-exact 准入
G1A -> GIT : fetch origin 并检出既有 admission 分支
GIT -> GH : 获取 planning 分支对象
G1A -> GIT : 从 origin/plan 分支 restore 四个 artifact
GIT --> G1A : 返回工作区内容
G1A -> GIT : 复算四个本地 blob SHA
GIT --> G1A : 返回 blob SHA
G1A -> GIT : 计算相对 origin/main 的 changed file 集合
GIT --> G1A : 返回 changed files
G1A --> DEV : 输出 blob MATCH 与 4-file 范围判定
@enduml
```

### 5.2.3 异常场景

1. **restore 来源不可达**
   a. 触发条件：`origin/plan/…` 未 fetch 或对象缺失。
   b. 系统行为：先执行有界 fetch；仍缺失则停止，不手工复制内容。
   c. 用户感知：`BLOCKED_FROZEN_AUTHORITY_UNREACHABLE`。
2. **本地 blob 不匹配**
   a. 触发条件：复算 SHA 与预期不等。
   b. 系统行为：不 commit；报告不匹配文件与两个 SHA。
   c. 用户感知：`ADMISSION_BLOB_MISMATCH`。
3. **工作区存在无关改动**
   a. 触发条件：本地有其他未提交变更。
   b. 系统行为：只允许四文件进入暂存区；不得 stash 后改写他人改动。
   c. 用户感知：`ADMISSION_SCOPE_VIOLATION`（若无法隔离）。
4. **第五个文件出现**
   a. 触发条件：diff 中出现非四文件路径。
   b. 系统行为：停止并列出多余路径。
   c. 用户感知：`ADMISSION_SCOPE_VIOLATION`。
5. **分支落后 main**
   a. 触发条件：base 不含最新 main。
   b. 系统行为：普通 merge main；冲突则停止，不手工改写 artifact。
   c. 用户感知：`BLOCKED_MERGE_CONFLICT`（如冲突）。

## 5.3 G1a 验证执行与 Revision 4 coverage identity

### 5.3.1 业务规则

1. **在最终 HEAD 上真实重跑**：`G1A-FR-018` When 四个 blob 匹配且 diff 精确为四文件，the G1a Admission Executor shall 在最终 HEAD 上执行全部六项验证命令。验收条件：六项均有本轮新证据。
2. **禁止沿用旧 PASS**：`G1A-FR-019` The G1a Admission Executor shall 禁止引用旧 Head `974d730e…` 的 6/6 PASS 作为本轮证据。验收条件：证据时间晚于最终提交。
3. **命令清单**：`G1A-FR-020` The G1a Admission Executor shall 至少执行：
   `node .specify/scripts/validate-governance.mjs`、
   `node .specify/scripts/tests/run-governance-tests.mjs`、
   `node .specify/scripts/validate-change-governance.mjs --base origin/main --head HEAD`、
   `node .specify/scripts/tests/run-change-governance-tests.mjs`、
   `node scripts/guard-static.mjs`、
   `node scripts/guard-static.mjs --self-test`。
   验收条件：六项命令原文与退出码均被记录。
4. **退出码为唯一通过依据**：`G1A-FR-021` The G1a Admission Executor shall 要求每条命令退出码为 `0`。验收条件：任一非零 → 整体验证 FAIL。
5. **governance 自测基线**：`G1A-FR-022` Where governance self-test 运行，the G1a Admission Executor shall 核验总数为 `19` 且通过数为 `19`。验收条件：出现 `19/19`；若少于 19 或有失败 → FAIL。
6. **change-governance 对抗自测基线**：`G1A-FR-023` Where change-governance adversarial self-test 运行，the G1a Admission Executor shall 核验总数为 `31` 且通过数为 `31`。验收条件：出现 `31/31`。
7. **guard 合成夹具基线**：`G1A-FR-024` Where guard self-test 运行，the G1a Admission Executor shall 核验合成夹具数为 `39` 且全部通过。验收条件：出现 39 个 synthetic fixtures 的通过记录。
8. **变更治理校验**：`G1A-FR-025` When 执行 change-governance 校验，the G1a Admission Executor shall 要求 `--base origin/main --head HEAD` 通过，且本 PR 是 admission-only、无 consuming change-binding、无产品变更。验收条件：退出码 0 且无 consuming binding 报错。
9. **禁止修改验证面**：`G1A-FR-026` The G1a Admission Executor shall 禁止修改验证器、脚本、测试、夹具、快照或期望值以取得 PASS。验收条件：diff 中不存在上述路径；若出现 → `ADMISSION_SCOPE_VIOLATION`。
10. **Coverage identity 五组比值**：`G1A-FR-027` When 核验 Revision 4 coverage identity，the G1a Admission Executor shall 要求 `020.FR` 69/69、`020.AS` 39/39、`020.NS` 42/42、`020.C20` 23/23、`020.EVC` 10/10，且每个集合的未覆盖差集为空。验收条件：五组比值均精确相等。
11. **包裹契约存在性**：`G1A-FR-028` The G1a Admission Executor shall 要求 `STRICT NATIVE HTTP` 与 `HTTP_OUTPUT_WRAPPED` 在 Revision 4 Frozen artifact 中存在，且契约要求结果为 `output.embeddings`。验收条件：两关键词可定位，且绑定 `output.embeddings`。
12. **顶层 embeddings 语义清除**：`G1A-FR-029` The G1a Admission Executor shall 要求不存在任何把顶层 `embeddings` 表述为有效/可接受输入的规范性语句。验收条件：历史描述或负例描述允许存在，但不得作为有效语义；出现有效语义 → FAIL。
13. **覆盖或契约不足即 FAIL**：`G1A-FR-030` If 任一 coverage 比值不足、包裹契约缺失或顶层 `embeddings` 仍为有效语义，then the G1a Admission Executor shall 判定 `G1A_VERIFICATION_FAIL` 且不得准入。验收条件：无 merge。

### 5.3.2 交互流程

```plantuml
@startuml
actor "G1a Admission Developer AI" as DEV
participant "G1a Admission Executor" as G1A
participant "Governance Validators" as GV
participant "Static Guard" as SG

DEV -> G1A : 请求执行 G1a 验证
G1A -> GV : validate-governance
GV --> G1A : 退出码 + 19/19 计数
G1A -> GV : run-governance-tests
GV --> G1A : 退出码 + 19/19 计数
G1A -> GV : validate-change-governance (base=origin/main, head=HEAD)
GV --> G1A : 退出码 + 结论
G1A -> GV : run-change-governance-tests
GV --> G1A : 退出码 + 31/31 计数
G1A -> SG : guard-static
SG --> G1A : 退出码
G1A -> SG : guard-static --self-test
SG --> G1A : 退出码 + 39 fixtures
G1A -> G1A : 核验 coverage identity 与 HTTP_OUTPUT_WRAPPED
G1A --> DEV : G1A_VERIFICATION_VERDICT
@enduml
```

### 5.3.3 异常场景

1. **验证命令非零退出**
   a. 触发条件：六项中任一退出码非 0。
   b. 系统行为：停止，不得修改测试或语义以"修复"；记录失败命令与关键输出。
   c. 用户感知：`G1A_VERIFICATION_FAIL`，不 merge。
2. **自测计数低于基线**
   a. 触发条件：19/19、31/31 或 39 fixtures 任一项不足。
   b. 系统行为：视为验证未通过；不得以"总数变化"自行解释为通过。
   c. 用户感知：`G1A_VERIFICATION_FAIL`。
3. **Coverage 身份缺口**
   a. 触发条件：FR/AS/NS/C20/EVC 中任一比值不等于满分。
   b. 系统行为：停止并输出缺口编号集合。
   c. 用户感知：`G1A_COVERAGE_INCOMPLETE`。
4. **包裹契约缺失或顶层语义残留**
   a. 触发条件：缺少 `HTTP_OUTPUT_WRAPPED` 或顶层 `embeddings` 仍被写成有效输入。
   b. 系统行为：停止；不得自行编辑 Frozen artifact 修补。
   c. 用户感知：`G1A_CONTRACT_INVALID`。
5. **验证超时**
   a. 触发条件：单条命令超过 15 分钟。
   b. 系统行为：记为 BLOCKED，不以超时当作通过。
   c. 用户感知：`BLOCKED_VERIFICATION_TIMEOUT`。

## 5.4 提交、推送与 Remote read-back

### 5.4.1 业务规则

1. **单次提交只含四文件**：`G1A-FR-031` When 全部前置验证通过，the G1a Admission Executor shall 创建只包含四个 artifact 的提交。验收条件：提交文件列表精确为四文件。
2. **提交信息**：`G1A-FR-032` The G1a Admission Executor shall 使用 `chore(s20): admit revision 4 frozen planning authority` 或语义等价且明确标注 revision 4 admission 的信息。验收条件：message 可识别为治理准入而非产品实现。
3. **推送到既有分支**：`G1A-FR-033` The G1a Admission Executor shall push 到既有 `admit/020-embedding-provider-adapter-foundation`。验收条件：无新分支、无新 PR、无 force。
4. **Head 必须改变**：`G1A-FR-034` When push 完成，the G1a Admission Executor shall 要求 PR #112 Head 不再等于 `974d730e…`。验收条件：新 Head 存在且可读。
5. **禁止项（提交范围）**：`G1A-FR-035` The G1a Admission Executor shall 禁止在任何提交中夹带非四文件变更。验收条件：逐提交文件集合均为四文件。
6. **Remote read-back 字段**：`G1A-FR-036` When push 完成，the G1a Admission Executor shall 从 GitHub 重新读取：new PR Head、changed files、四个 remote blob SHA、unresolved review thread 数量、全部 check 状态。验收条件：五类字段均有新读取记录。
7. **read-back 范围结论**：`G1A-FR-037` The G1a Admission Executor shall 要求 read-back 显示 Changed files 精确为 `4`、Production `0`、Authority Docs `0`。验收条件：三项均成立。
8. **read-back blob 结论**：`G1A-FR-038` The G1a Admission Executor shall 要求四个 remote blob 全部等于 Revision 4 冻结值。验收条件：四项 `MATCH`。
9. **read-back 不匹配即阻断**：`G1A-FR-039` If read-back 任一字段不匹配，then the G1a Admission Executor shall 输出 `BLOCKED_REMOTE_READBACK_MISMATCH`，并禁止更新 PR body、禁止 resolve thread、禁止 merge。验收条件：无后续写操作。

### 5.4.2 交互流程

```plantuml
@startuml
actor "G1a Admission Developer AI" as DEV
participant "G1a Admission Executor" as G1A
participant "Local Git Repository" as GIT
participant "GitHub Remote" as GH

DEV -> G1A : 请求提交并推送
G1A -> GIT : commit 四个 artifact
G1A -> GIT : 复算本地 blob SHA
GIT --> G1A : 四个 SHA MATCH
G1A -> GH : push 到既有 admission 分支
GH --> G1A : 新 Head SHA
G1A -> GH : 读取 PR #112 changed files / blobs / threads / checks
GH --> G1A : 返回 read-back 状态
G1A --> DEV : MATCH 或 BLOCKED_REMOTE_READBACK_MISMATCH
@enduml
```

### 5.4.3 异常场景

1. **push 被拒绝**
   a. 触发条件：远端拒绝或鉴权失败。
   b. 系统行为：不得改用 force-push；记录失败原因并停止。
   c. 用户感知：`BLOCKED_PUSH_REJECTED`。
2. **新 Head 未变化**
   a. 触发条件：push 后 PR Head 仍为旧值。
   b. 系统行为：停止并核对 ref。
   c. 用户感知：`BLOCKED_HEAD_UNCHANGED`。
3. **read-back 出现第五个文件**
   a. 触发条件：GitHub 返回 changedFiles 大于 4。
   b. 系统行为：停止；不 resolve thread；不 merge。
   c. 用户感知：`ADMISSION_SCOPE_VIOLATION`。
4. **read-back blob 不匹配**
   a. 触发条件：远端 blob 与冻结值不等。
   b. 系统行为：停止；不得以本地内容"声明一致"。
   c. 用户感知：`BLOCKED_REMOTE_READBACK_MISMATCH`。

## 5.5 PR #112 元数据更新与 P2 review thread 处置

### 5.5.1 业务规则

1. **body 必须升级为 Revision 4**：`G1A-FR-040` When read-back 正确，the G1a Admission Executor shall 将 PR #112 body 从 Revision 3 身份更新为 Revision 4 身份。验收条件：body 不再引用旧 Revision 3 作为当前身份。
2. **body 必含身份字段**：`G1A-FR-041` The G1a Admission Executor shall 在 body 中记录：Spec Revision 4、`spec.md` blob `76c10f4fc81907cb1dcb37f5d522ec7086efef5b`、Planning HEAD `6b50f7456d800e02cbe74222b9c8f4b765026e9b`、`plan.md` `b723883dd94c7f497c385b87a539edf2e2324c00`、`checklist.md` `a0be3cee368dfcacb362079ab5d571004a1b826d`、`tasks.md` `27921133cd0af7cf13e7e26b259f088e115862b4`。验收条件：六个字段全部存在且精确。
3. **body 必含 Provider 契约**：`G1A-FR-042` The G1a Admission Executor shall 在 body 中声明 Provider response contract 为 `STRICT NATIVE HTTP` 的 `HTTP_OUTPUT_WRAPPED`。验收条件：两关键词同段落出现。
4. **body 必含三个 FINAL PASS**：`G1A-FR-043` The G1a Admission Executor shall 记录 `Plan AI 1 FINAL PASS`、`Plan AI 2 FINAL PASS`、`Audit 1 FINAL PASS`。验收条件：三项均存在。
5. **body 必须声明非产品实现**：`G1A-FR-044` The G1a Admission Executor shall 明确说明本 PR 是 admission-only governance PR，不是产品 implementation PR，且不含 Adapter 实现或 Provider 调用。验收条件：body 中出现明确的 out-of-scope 声明。
6. **body 禁止虚假完成声明**：`G1A-FR-045` The G1a Admission Executor shall 禁止在 body 中声称产品 READY、Provider 已验证、Adapter 已实现或 Phase 3 已交付。验收条件：不存在此类声明。
7. **先在 thread 内回复**：`G1A-FR-046` When 处理既有 P2 finding `Preserve the native HTTP response's output envelope.`，the G1a Admission Executor shall 先在原 review thread 内回复，再考虑 resolve。验收条件：回复发生在 resolve 之前。
8. **回复必含九项内容**：`G1A-FR-047` The G1a Admission Executor shall 在回复中包含：(1) finding 已确认；(2) 已通过正式 Authority change control 修复；(3) Revision 4 Spec 的 exact commit 与 blob；(4) Planning reconciliation exact HEAD；(5) `plan.md` / `checklist.md` / `tasks.md` 已同步；(6) 当前契约为 `HTTP_OUTPUT_WRAPPED`，结果为 `output.embeddings` only；(7) 顶层扁平 `embeddings` 为 negative case；(8) Audit 1 已重新 PASS；(9) 新 PR Head 已包含这些 exact artifacts。验收条件：九项逐项可核对。
9. **禁止 push 前 resolve**：`G1A-FR-048` The G1a Admission Executor shall 禁止在 push 之前 resolve 该 thread。验收条件：resolve 时间晚于 push 与 read-back 时间。
10. **resolve 前置条件**：`G1A-FR-049` While 未确认新 PR Head remote read-back 正确，the G1a Admission Executor shall 保持 thread unresolved。验收条件：read-back 失败时 thread 状态仍为 unresolved。
11. **resolve 后必须回读**：`G1A-FR-050` When thread 被 resolve，the G1a Admission Executor shall 通过 GitHub API 回读并确认 unresolved thread 数量为 `0`。验收条件：回读结果而非推断结果。

### 5.5.2 交互流程

```plantuml
@startuml
actor "G1a Admission Developer AI" as DEV
actor "PR Reviewer" as REV
participant "G1a Admission Executor" as G1A
participant "GitHub Remote" as GH

G1A -> GH : 更新 PR #112 body 为 Revision 4 身份
GH --> G1A : body 更新成功
REV -> GH : 原 P2 finding（output envelope）
G1A -> GH : 在原 thread 内回复九项处置结论
GH --> G1A : 回复已发布
G1A -> GH : 确认新 Head read-back 正确
G1A -> GH : resolve 该 thread
GH --> G1A : unresolved threads = 0
G1A --> DEV : thread 状态 RESOLVED
@enduml
```

### 5.5.3 异常场景

1. **body 更新失败**
   a. 触发条件：GitHub 写入失败。
   b. 系统行为：重试有界；仍失败则停止，不 resolve thread。
   c. 用户感知：`BLOCKED_PR_BODY_UPDATE`。
2. **thread 回复失败**
   a. 触发条件：回复发布失败。
   b. 系统行为：不得直接 resolve。
   c. 用户感知：`BLOCKED_THREAD_REPLY_FAILED`。
3. **read-back 未确认即尝试 resolve**
   a. 触发条件：执行顺序被颠倒。
   b. 系统行为：必须回退为未 resolve 状态或标记流程无效。
   c. 用户感知：`BLOCKED_RESOLUTION_ORDER_VIOLATION`。
4. **resolve 后仍未清零**
   a. 触发条件：回读仍有 unresolved thread。
   b. 系统行为：停止 merge，列出未清零 thread。
   c. 用户感知：`BLOCKED_UNRESOLVED_THREADS`。

> 说明：Review thread 的阶段归属（原本属 Audit 2 范围）不改变本轮处置要求。本规格要求在本轮执行该处置，但不得把该处置解释为进入 Audit 2 或 G2。

## 5.6 CI 门禁

### 5.6.1 业务规则

1. **读取真实 check**：`G1A-FR-051` When 新 Head 已推送，the G1a Admission Executor shall 等待并读取该 Head 的真实 check 列表与结论。验收条件：每项 check 有 name、status、conclusion。
2. **禁止沿用旧 Head 结论**：`G1A-FR-052` The G1a Admission Executor shall 禁止使用旧 Head `974d730e…` 的 6/6 PASS 作为新 Head 证据。验收条件：证据绑定新 Head SHA。
3. **required checks 全通过**：`G1A-FR-053` The G1a Admission Executor shall 要求全部 required checks 结论为 `PASS`/`SUCCESS`。验收条件：不存在 FAIL、TIMEOUT、CANCELLED、ACTION_REQUIRED。
4. **thread 是否属分支保护要求**：`G1A-FR-054` Where thread resolution 属于 branch protection 要求，the G1a Admission Executor shall 确认该 thread 已真正 resolved。验收条件：回读 unresolved = 0。
5. **任一失败即不 merge**：`G1A-FR-055` If 任一 required check 未通过或仍 pending，then the G1a Admission Executor shall 不执行 merge。验收条件：PR 保持未合并。
6. **禁止绕过**：`G1A-FR-056` The G1a Admission Executor shall 禁止 admin merge、禁止绕过 required checks、禁止强制 merge。验收条件：merge 由正常方法完成。

### 5.6.2 交互流程

```plantuml
@startuml
actor "G1a Admission Developer AI" as DEV
participant "G1a Admission Executor" as G1A
participant "GitHub CI" as CI
participant "GitHub Remote" as GH

G1A -> CI : 等待新 Head checks
CI --> G1A : status / conclusion（逐项）
G1A -> GH : 读取 required checks 与 mergeable
GH --> G1A : 返回门禁状态
G1A --> DEV : CI_GATE_PASS 或 CI_GATE_FAIL
@enduml
```

### 5.6.3 异常场景

1. **check 失败**
   a. 触发条件：任一 required check 为 FAIL。
   b. 系统行为：不 merge；不修改测试求绿。
   c. 用户感知：`CI_GATE_FAIL`。
2. **check 长时间 pending**
   a. 触发条件：有界等待后仍 pending。
   b. 系统行为：不 merge；输出 `BLOCKED_CHECKS_PENDING`。
   c. 用户感知：`BLOCKED_CHECKS_PENDING`。
3. **required check 缺失**
   a. 触发条件：分支保护要求的 check 未出现在列表中。
   b. 系统行为：视为未满足，不 merge。
   c. 用户感知：`BLOCKED_REQUIRED_CHECK_MISSING`。

## 5.7 Merge 门禁与 G1a 合并

### 5.7.1 业务规则

1. **七项门禁全满足**：`G1A-FR-057` The G1a Admission Executor shall 仅在以下全部成立时执行 merge：(1) changed files 精确为 4；(2) 四个 blob exact MATCH；(3) 六项 mandatory validators PASS；(4) 新 Head CI PASS；(5) unresolved review threads = 0；(6) mergeable = `YES`/`MERGEABLE`；(7) required branch protections 满足。验收条件：七项逐项为真。
2. **merge 前重读**：`G1A-FR-058` When 门禁看似满足，the G1a Admission Executor shall 在 merge 前重新读取 mergeable 与 unresolved thread 数。验收条件：读取时间晚于最后一次写操作。
3. **正常 merge 方法**：`G1A-FR-059` The G1a Admission Executor shall 使用仓库当前允许的正常 merge 方法。验收条件：无 force、无 admin、无 bypass。
4. **base 必须为 main**：`G1A-FR-060` The G1a Admission Executor shall 要求 PR #112 base 为 `main`，且 merge 目标为 `main`。验收条件：merge commit 进入 `main`。
5. **任一门禁失败不得 merge**：`G1A-FR-061` If 任一门禁条件不成立，then the G1a Admission Executor shall 停止并输出 `MERGE_GATE_FAIL`。验收条件：PR 保持 OPEN。

### 5.7.2 交互流程

```plantuml
@startuml
actor "G1a Admission Developer AI" as DEV
participant "G1a Admission Executor" as G1A
participant "GitHub Remote" as GH

DEV -> G1A : 请求执行 merge
G1A -> GH : 重读 changed files / blobs / threads / mergeable / checks
GH --> G1A : 门禁状态
G1A -> G1A : 七项门禁判定
G1A -> GH : 正常 merge（base=main）
GH --> G1A : merged = true, merge commit SHA
G1A --> DEV : SLICE 20 G1a MERGED
@enduml
```

### 5.7.3 异常场景

1. **mergeable 变为 CONFLICTING**
   a. 触发条件：合并前状态变化。
   b. 系统行为：停止；不得 force merge；如需集成 main，使用普通 merge 且有界重试。
   c. 用户感知：`MERGE_GATE_FAIL`。
2. **merge 接口报错**
   a. 触发条件：GitHub 拒绝 merge。
   b. 系统行为：不重试为 force；读取原因并停止。
   c. 用户感知：`BLOCKED_MERGE_REJECTED`。
3. **thread 在 merge 前被重新打开**
   a. 触发条件：unresolved 数量从 0 变回非 0。
   b. 系统行为：不 merge。
   c. 用户感知：`BLOCKED_UNRESOLVED_THREADS`。

## 5.8 Post-merge 验证与 STOP 边界

### 5.8.1 业务规则

1. **main 必须包含四个 blob**：`G1A-FR-062` When merge 完成，the G1a Admission Executor shall 重新读取 `origin/main` 并证明 `specs/020-embedding-provider-adapter-foundation/` 下四个 blob SHA 精确等于 Revision 4 冻结值。验收条件：四项 `MATCH`。
2. **PR 必须为 MERGED**：`G1A-FR-063` The G1a Admission Executor shall 重新读取 PR #112 并确认 state 为 `MERGED`，记录 merge commit SHA。验收条件：mergedAt 非空且 merge commit 可读。
3. **新 main 身份**：`G1A-FR-064` The G1a Admission Executor shall 记录 merge 后的新 `origin/main` SHA。验收条件：报告中包含 `New main <sha>`。
4. **post-merge 不匹配即失败**：`G1A-FR-065` If post-merge 任一 blob 不匹配或 PR 不为 MERGED，then the G1a Admission Executor shall 输出 `BLOCKED_POST_MERGE_VERIFICATION`，不得声明成功。验收条件：最终状态非 FINAL PASS。
5. **立即 STOP**：`G1A-FR-066` When post-merge 验证完成，the G1a Admission Executor shall 立即停止，不得进入 G1b。验收条件：本轮不产生 G1b 分支、PR、实现或审计动作。
6. **禁止项（G1b 与实现）**：`G1A-FR-067` The G1a Admission Executor shall 禁止：修改 `.specify/implementation-ownership.json`；创建 G1b branch；创建 G1b PR；修改 Rule 8；Adapter implementation；provider call；product implementation；G2 audit；Audit 2。验收条件：全部动作均未发生。
7. **最终报告字段**：`G1A-FR-068` The G1a Admission Executor shall 输出：G1a PR #112、Previous Head `974d730ef29267d003811da96310f4614abc2fac`、Final Head、Changed files `4`、四个 blob、Review thread `RESOLVED`、CI `PASS`、Merged `YES/NO`、New main SHA（若已合并）。验收条件：九项字段齐全。
8. **机械成功结论**：`G1A-FR-069` The G1a Admission Executor shall 仅当全部门禁与 post-merge 验证成立时才输出 `SLICE 20 G1a FINAL PASS`；否则输出 `BLOCKED` / `NOT MERGED`。验收条件：成功结论与证据一一对应。

### 5.8.2 交互流程

```plantuml
@startuml
actor "G1a Admission Developer AI" as DEV
participant "G1a Admission Executor" as G1A
participant "GitHub Remote" as GH

G1A -> GH : 读取 origin/main 的四个 blob
GH --> G1A : 返回 blob SHA
G1A -> GH : 读取 PR #112 状态与 merge commit
GH --> G1A : 返回 MERGED + merge SHA
G1A --> DEV : post-merge 结论（FINAL PASS / BLOCKED）
DEV -> G1A : 请求进入 G1b
G1A --> DEV : 拒绝：STOP（G1b NOT STARTED）
@enduml
```

### 5.8.3 异常场景

1. **main blob 不匹配**
   a. 触发条件：merge 后任一 blob 与冻结值不等。
   b. 系统行为：不得声明 FINAL PASS；输出实际/预期。
   c. 用户感知：`BLOCKED_POST_MERGE_VERIFICATION`。
2. **PR 未标记 MERGED**
   a. 触发条件：merge 调用成功但状态未更新。
   b. 系统行为：有界回读后仍不一致则 BLOCKED。
   c. 用户感知：`BLOCKED_POST_MERGE_VERIFICATION`。
3. **请求进入 G1b**
   a. 触发条件：上游要求继续实现 Adapter 或创建 G1b PR。
   b. 系统行为：拒绝并引用 STOP 边界。
   c. 用户感知：`G1B_NOT_AUTHORIZED_BY_THIS_SLICE`。

---

# 6. 数据约束

## 6.1 Frozen Artifact Manifest

1. **path**：必须是 `specs/020-embedding-provider-adapter-foundation/` 下的四个固定相对路径之一；不得改名、移动或新增第五项。
2. **blob_sha**：必须是 40 位十六进制 Git blob SHA；必须等于 Revision 4 冻结值之一。
3. **source_branch**：必须是 `plan/020-embedding-provider-adapter-foundation`。
4. **source_head**：必须是 `6b50f7456d800e02cbe74222b9c8f4b765026e9b`。
5. **match_state**：取值仅允许 `MATCH` 或 `MISMATCH`；四项全部为 `MATCH` 才构成准入前提。

## 6.2 Admission Branch State

1. **branch_name**：必须是 `admit/020-embedding-provider-adapter-foundation`；不得变更。
2. **base_branch**：必须是 `main`。
3. **head_before**：必须是 `974d730ef29267d003811da96310f4614abc2fac`；记录为 Previous Head。
4. **head_after**：必须是 push 后 GitHub 返回的新 Head；必须不等于 `head_before`。
5. **changed_files**：必须精确等于 `4`；取值范围为整数，非 4 即违规。
6. **production_files_changed**：必须为 `0`。
7. **authority_docs_changed**：必须为 `0`。
8. **mergeable**：门禁时取值必须为 `MERGEABLE`（或等价的 `YES`）。

## 6.3 Verification Evidence Record

1. **command**：必须是六项命令之一的原文；不得改写命令以规避失败。
2. **head_sha**：必须是执行时的最终 Head。
3. **executed_at**：必须晚于最终 artifact 提交时间。
4. **exit_code**：必须是整数；通过要求为 `0`。
5. **baseline_counts**：governance 必须为 `19/19`，change-governance adversarial 必须为 `31/31`，guard self-test 必须为 `39` synthetic fixtures；不足即不通过。
6. **verdict**：取值仅允许 `PASS`、`FAIL`、`BLOCKED`；任一 `FAIL` 或 `BLOCKED` 禁止 merge。

## 6.4 Coverage Identity Record

1. **fr**：必须为 `69/69`。
2. **as**：必须为 `39/39`。
3. **ns**：必须为 `42/42`。
4. **c20**：必须为 `23/23`。
5. **evc**：必须为 `10/10`。
6. **wrapped_contract**：必须同时存在 `STRICT NATIVE HTTP` 与 `HTTP_OUTPUT_WRAPPED`，且结果位置为 `output.embeddings`。
7. **flat_top_level_effective**：必须为 `false`；历史描述与负例描述不计为有效语义。
8. **verdict**：任一比值不足或契约不成立即 `FAIL`。

## 6.5 Review Thread Record

1. **thread_finding**：必须为 `Preserve the native HTTP response's output envelope.`。
2. **reply_before_resolve**：必须为 `true`；顺序不可颠倒。
3. **reply_items**：必须包含九项内容且可逐项核对；缺一项即不得 resolve。
4. **head_at_reply**：必须是回复时的 PR Head。
5. **head_at_resolve**：必须是 resolve 时的 PR Head，且必须已通过 remote read-back。
6. **unresolved_after**：必须为 `0`，且必须来自 GitHub 回读而非推断。

## 6.6 Merge Gate Record

1. **gate_changed_files_4**：必须为 `true`。
2. **gate_blobs_match**：必须为 `true`。
3. **gate_validators_pass**：必须为 `true`。
4. **gate_new_head_ci_pass**：必须为 `true`。
5. **gate_unresolved_threads_zero**：必须为 `true`。
6. **gate_mergeable**：必须为 `true`。
7. **gate_branch_protection**：必须为 `true`。
8. **merge_method**：必须为仓库当前允许的正常方法；禁止 `force`、`admin`、`bypass`。
9. **decision**：取值仅允许 `MERGED`、`NOT_MERGED`、`BLOCKED`。

## 6.7 Post-merge Record

1. **new_main_sha**：必须是 merge 后 `origin/main` 的 40 位十六进制 SHA。
2. **main_spec_blob**：必须等于 `76c10f4fc81907cb1dcb37f5d522ec7086efef5b`。
3. **main_plan_blob**：必须等于 `b723883dd94c7f497c385b87a539edf2e2324c00`。
4. **main_checklist_blob**：必须等于 `a0be3cee368dfcacb362079ab5d571004a1b826d`。
5. **main_tasks_blob**：必须等于 `27921133cd0af7cf13e7e26b259f088e115862b4`。
6. **pr_state**：必须为 `MERGED`。
7. **merge_commit_sha**：必须是可读取的 40 位十六进制 SHA。
8. **final_status**：取值仅允许 `SLICE 20 G1a FINAL PASS` 或 `BLOCKED` / `NOT MERGED`。

---

# 7. 需求编号索引与验收场景

> 本章为可核查索引，不新增语义；所有条目均追溯到 §5 的 `G1A-FR` 规则。
>
> **命名空间声明**：本规格的 `G1A-FR` / `G1A-AS` / `G1A-NS` / `G1A-CK` / `G1A-EV` 是本准入任务的编号空间，与 020 Frozen artifact 内部的 `020.FR` / `020.AS` / `020.NS` / `020.C20` / `020.EVC` 是两个不同命名空间；前者不得替代后者，后者也不构成本规格的完成证据。本规格的 `G1A-FR` 恰好为 69 条属编号结果，不表示 020.FR 已满足 69/69；后者必须由 §5.3 的独立机械核验证明。

## 7.1 功能需求映射

| ID | 主题 | 上游 |
|---|---|---|
| G1A-FR-001 — G1A-FR-007 | Remote Truth 读取与冻结核验 | Frozen Planning Freeze / 任务 §1、§3 |
| G1A-FR-008 — G1A-FR-017 | byte-exact 搬运与 4-file diff 约束 | 任务 §4、§5、§6 |
| G1A-FR-018 — G1A-FR-030 | 六项验证与 Revision 4 coverage identity | 任务 §7、§8 |
| G1A-FR-031 — G1A-FR-039 | Commit / push / remote read-back | 任务 §9、§10 |
| G1A-FR-040 — G1A-FR-050 | PR body 与 P2 review thread 时序 | 任务 §11、§12 |
| G1A-FR-051 — G1A-FR-056 | CI 门禁 | 任务 §13 |
| G1A-FR-057 — G1A-FR-061 | Merge 门禁 | 任务 §14 |
| G1A-FR-062 — G1A-FR-069 | Post-merge 验证与 STOP 边界 | 任务 §15、§16、§17 |

## 7.2 验收场景（AS）

1. **G1A-AS-001** Given 六个 Frozen 身份值全部与预期一致，When 执行 Remote Truth 核验，Then 输出 `FROZEN_BASELINE_MATCH` 并允许进入搬运。**上游**：G1A-FR-001..006
2. **G1A-AS-002** Given Planning HEAD 与四个 blob 未变但 `origin/main` 前进，When 分支落后，Then 使用普通 merge 集成 main 后继续。**上游**：G1A-FR-003、G1A-FR-007
3. **G1A-AS-003** Given 四个 artifact 从 `origin/plan` restore 完成，When 复算 blob，Then 四项精确等于冻结值。**上游**：G1A-FR-008..010
4. **G1A-AS-004** Given 四个 blob 匹配，When 相对 `origin/main` 计算 diff，Then changed files = 4 且集合完全一致。**上游**：G1A-FR-012..015
5. **G1A-AS-005** Given 最终 Head 已确定，When 执行六项命令，Then 六项退出码均为 0 且计数为 19/19、31/31、39 fixtures。**上游**：G1A-FR-018..025
6. **G1A-AS-006** Given 六项命令通过，When 核验 coverage identity，Then 五组比值精确为 69/69、39/39、42/42、23/23、10/10。**上游**：G1A-FR-027
7. **G1A-AS-007** Given 020 Frozen artifact 存在包裹契约，When 检查 Provider 契约，Then `STRICT NATIVE HTTP` + `HTTP_OUTPUT_WRAPPED` 存在且结果为 `output.embeddings`。**上游**：G1A-FR-028
8. **G1A-AS-008** Given 顶层 `embeddings` 仅出现在历史或负例描述，When 检查规范性语义，Then 无有效顶层接受语义，判定 PASS。**上游**：G1A-FR-029
9. **G1A-AS-009** Given 验证全部通过，When 提交，Then 提交只含四文件且 message 为 `chore(s20): admit revision 4 frozen planning authority`。**上游**：G1A-FR-031、032
10. **G1A-AS-010** Given 提交完成，When push 到既有 admission 分支，Then PR Head 从 `974d730e…` 变化且无新 PR。**上游**：G1A-FR-033、034
11. **G1A-AS-011** Given push 完成，When 执行 remote read-back，Then changed files = 4、Production = 0、Authority Docs = 0、四 blob MATCH。**上游**：G1A-FR-036..038
12. **G1A-AS-012** Given read-back 正确，When 更新 PR body，Then body 含 Revision 4 六项身份字段与三个 FINAL PASS。**上游**：G1A-FR-040..043
13. **G1A-AS-013** Given body 已更新且 read-back 正确，When 回复 P2 thread，Then 回复含九项内容且发生于 resolve 之前。**上游**：G1A-FR-046、047
14. **G1A-AS-014** Given 回复已发布且新 Head 已确认，When resolve thread，Then GitHub 回读 unresolved = 0。**上游**：G1A-FR-048..050
15. **G1A-AS-015** Given 新 Head 已推送，When 读取 checks，Then 全部 required checks 为 PASS 且不引用旧 Head 结论。**上游**：G1A-FR-051..053
16. **G1A-AS-016** Given 七项 merge 门禁全部为真，When 执行 normal merge，Then PR #112 状态为 MERGED 且 merge commit 进入 main。**上游**：G1A-FR-057..060
17. **G1A-AS-017** Given merge 完成，When 读取 `origin/main`，Then 四个 blob SHA 精确匹配且 PR 为 MERGED。**上游**：G1A-FR-062..064
18. **G1A-AS-018** Given post-merge 验证通过，When 输出最终报告，Then 九项字段齐全并输出 `SLICE 20 G1a FINAL PASS`。**上游**：G1A-FR-068、069
19. **G1A-AS-019** Given G1a 已完成，When 上游要求进入 G1b，Then 拒绝并输出 `G1B_NOT_AUTHORIZED_BY_THIS_SLICE`。**上游**：G1A-FR-066、067
20. **G1A-AS-020** Given post-merge 任一 blob 不匹配，When 输出结论，Then 输出 `BLOCKED_POST_MERGE_VERIFICATION`，不得声称成功。**上游**：G1A-FR-065

## 7.3 负例与禁止场景（NS）

1. **G1A-NS-01** 禁止编辑 Spec 语义。验收条件：四个 artifact 的 diff 不包含任何人工改写内容。
2. **G1A-NS-02** 禁止编辑 Plan / Checklist / Tasks 语义。验收条件：三个文件同样为 blob 替换。
3. **G1A-NS-03** 禁止手工复制内容替代 restore。验收条件：搬运来源为 planning 分支对象。
4. **G1A-NS-04** 禁止出现第五个 changed file。验收条件：changedFiles = 4。
5. **G1A-NS-05** 禁止修改 `.specify/implementation-ownership.json`。
6. **G1A-NS-06** 禁止修改 `scripts/guard-static.mjs`。
7. **G1A-NS-07** 禁止修改 `.specify/change-bindings/**`。
8. **G1A-NS-08** 禁止修改 `Docs/**`。
9. **G1A-NS-09** 禁止修改 `apps/**` 或 `packages/**`。
10. **G1A-NS-10** 禁止修改 `db/**` 或新增迁移。
11. **G1A-NS-11** 禁止修改 `tests/**`、快照、夹具或期望值。
12. **G1A-NS-12** 禁止修改 `package.json` / `bun.lock*` / 环境文件 / CI 配置 / `docker-compose*`。
13. **G1A-NS-13** 禁止引入 Slice 19 或其他历史切片文件。
14. **G1A-NS-14** 禁止为取得 PASS 而降低验证强度。
15. **G1A-NS-15** 禁止沿用旧 Head 的 6/6 PASS 作为新 Head 证据。
16. **G1A-NS-16** 禁止 force-push、rebase、history rewrite、branch deletion。
17. **G1A-NS-17** 禁止创建新的 G1a PR 或替代分支。
18. **G1A-NS-18** 禁止在 push 前 resolve review thread。
19. **G1A-NS-19** 禁止 admin merge、bypass required checks、force merge。
20. **G1A-NS-20** 禁止把 admission PR 描述为产品 implementation PR。
21. **G1A-NS-21** 禁止声称产品 READY、Provider 已验证或 Adapter 已实现。
22. **G1A-NS-22** 禁止修改 Rule 8。
23. **G1A-NS-23** 禁止创建 G1b 分支或 G1b PR。
24. **G1A-NS-24** 禁止 Adapter implementation 或 provider call。
25. **G1A-NS-25** 禁止 G2 audit 或 Audit 2。
26. **G1A-NS-26** 禁止把 UNKNOWN / BLOCKED / NOT MERGED 表述为 PASS。

## 7.4 检查点（CK）

1. **G1A-CK-01** Remote Truth 六类字段已现场读取并记录。
2. **G1A-CK-02** 冻结身份漂移判定为 `MATCH`（或已 BLOCKED）。
3. **G1A-CK-03** 四个本地 blob 全部 `MATCH`。
4. **G1A-CK-04** changed files 精确为 4，Production = 0，Authority Docs = 0。
5. **G1A-CK-05** 六项命令在新 Head 上均有本轮证据且退出码为 0。
6. **G1A-CK-06** 自测基线为 19/19、31/31、39 fixtures（或更高且全通过）。
7. **G1A-CK-07** Coverage identity 为 69/69、39/39、42/42、23/23、10/10。
8. **G1A-CK-08** `STRICT NATIVE HTTP` + `HTTP_OUTPUT_WRAPPED` 存在，顶层 `embeddings` 无有效语义。
9. **G1A-CK-09** 新 Head 的 remote read-back 正确且 changed files = 4。
10. **G1A-CK-10** PR body 已升级为 Revision 4 并含三个 FINAL PASS。
11. **G1A-CK-11** Thread 回复九项齐全且 resolve 时序正确，unresolved = 0。
12. **G1A-CK-12** 新 Head required checks 全部 PASS。
13. **G1A-CK-13** 七项 merge 门禁全部为真且使用正常 merge。
14. **G1A-CK-14** Post-merge 四个 blob 在 main 上 MATCH 且 PR 为 MERGED。
15. **G1A-CK-15** STOP：未进入 G1b，未发生任何产品实现动作。

## 7.5 验收证据（G1A-EV）

| 证据 ID | 验收项 | 证据类型 | 所需证据 |
|---|---|---|---|
| G1A-EV-01 | Remote Truth 读取 | remote read | 记录 main / planning HEAD / 四 blob / PR 元数据 / thread 数 |
| G1A-EV-02 | 冻结漂移判定 | deterministic check | SHA 对比表与结论 |
| G1A-EV-03 | Byte-exact 搬运 | deterministic check | 四个本地 blob SHA 与预期逐个相等 |
| G1A-EV-04 | 4-file diff | diff inspection | changed files 列表 = 四路径 |
| G1A-EV-05 | Production / Authority 零变更 | diff inspection | 两项计数均为 0 |
| G1A-EV-06 | governance validate | command | `node .specify/scripts/validate-governance.mjs` 退出码 0 |
| G1A-EV-07 | governance self-test | command | `node .specify/scripts/tests/run-governance-tests.mjs` 退出码 0，19/19 |
| G1A-EV-08 | change-governance validate | command | `--base origin/main --head HEAD` 退出码 0 |
| G1A-EV-09 | change-governance adversarial | command | 31/31，退出码 0 |
| G1A-EV-10 | guard static | command | 退出码 0 |
| G1A-EV-11 | guard self-test | command | 39 synthetic fixtures 全通过，退出码 0 |
| G1A-EV-12 | Coverage identity | deterministic check | 五组比值与差集为空 |
| G1A-EV-13 | Provider 契约 | content check | `HTTP_OUTPUT_WRAPPED` + `output.embeddings`，顶层语义无效 |
| G1A-EV-14 | Remote read-back | remote read | new Head / changed files / 四 blob / threads / checks |
| G1A-EV-15 | PR body | remote read | Revision 4 六字段 + 三 FINAL PASS + non-implementation 声明 |
| G1A-EV-16 | Review thread | remote read | 九项回复 + resolve 时序 + unresolved = 0 |
| G1A-EV-17 | CI 门禁 | remote read | 新 Head 全部 required checks PASS |
| G1A-EV-18 | Merge 门禁 | remote read | 七项为真 + normal merge |
| G1A-EV-19 | Post-merge | remote read | main 四 blob MATCH + PR MERGED + merge commit |
| G1A-EV-20 | STOP 边界 | process audit | 无 G1b / 无实现 / 无 registry 变更 |

---

# 8. 成功标准

1. **SC-001**：PR #112 的 changed files 精确为 4，且四个 remote blob 与 Revision 4 冻结值逐字节一致。
2. **SC-002**：六项 G1a 验证命令在最终 Head 上全部退出码为 0，且自测基线为 19/19、31/31、39 fixtures。
3. **SC-003**：Revision 4 coverage identity 为 FR 69/69、AS 39/39、NS 42/42、C20 23/23、EVC 10/10，且 `STRICT NATIVE HTTP` / `HTTP_OUTPUT_WRAPPED` 存在、顶层 `embeddings` 无有效语义。
4. **SC-004**：PR #112 body 已更新为 Revision 4 身份，并明确本 PR 为 admission-only。
5. **SC-005**：P2 review thread 已按"先回复九项、后 resolve"顺序处理，且 unresolved = 0。
6. **SC-006**：新 Head 的 required checks 全部 PASS，且未引用旧 Head 结论。
7. **SC-007**：七项 merge 门禁全部满足后，PR #112 以正常方法 MERGED。
8. **SC-008**：post-merge 证明 `origin/main` 包含四个精确 blob，并记录新 main SHA。
9. **SC-009**：本轮未进入 G1b，未发生 Adapter 实现、Provider 调用、产品实现、G2 或 Audit 2。
10. **SC-010**：最终报告九项字段齐全，成功时输出 `SLICE 20 G1a FINAL PASS`。

---

# 9. 假设与开放问题

1. **已允许假设**：Plan AI 1 Revision 4、Plan AI 2 reconciliation 与 Audit 1 的 FINAL PASS 已经是既成事实，本规格只引用，不重新执行或重新判定。
2. **已允许假设**：四个 artifact 的内部编号语义（69/39/42/23/10）由 Frozen artifact 自身定义，本规格只核验其完整度，不重述或改变语义。
3. **已允许假设**：PR #112 的分支保护要求以仓库当前实际配置为准；本规格要求满足其全部 required checks 与 review thread 条件。
4. **NEEDS UPSTREAM DECISION**：若执行时发现 `origin/main` 或 Planning Freeze 已漂移，或出现第五个文件、验证基线不足、契约缺失，则必须停止并请求上游决定，**不得自行修复**。
5. **NEEDS UPSTREAM DECISION**：若 review thread 在回复后仍被 reviewer 判定未解决，不得以"已回复"替代 resolved 状态，不得 merge。