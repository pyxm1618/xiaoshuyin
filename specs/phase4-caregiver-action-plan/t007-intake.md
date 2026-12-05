# Phase 4 T007 / 第 09 项接续记录

## Scope and upstream traceability

本轮是现有 Phase 4、T007 的接续，不创建第二路线图。依据 FR-004–FR-006、U13/U15、V1-C03/C09–C11/C20/C25/C28/C32、产品 §27 Case I，以及技术 §§6.6–6.8、7.3、9、24–25、27、28.4。

目标：已激活计划的本人执行反馈，准确 PlanVersion / Case / Family / 适用 Task 的绑定、来源和 UNKNOWN；当前有权家长的任务、反馈与随访回读；已有 Safety Authority 判定暂停后的普通执行和提醒抑制。不得自行定义风险规则、解除 Safety、补造专业发布或保护证据。结果可供 GOAL-R 消费，不替代其原有整项验收。

原 T007 还要求 CASE_OVERALL Review 开立、历史、完成与 CONTINUE / ADJUST_PLAN / REASSESS。任何本轮未交付部分仍是原 T007 的缺口，不能把存储、入队或部分 API 登记为 T007 完成。原 task checkbox 和 VERIFY 合同保持不变。

## Specify / Clarify / Spec Freeze

本轮用户消息提供开发目标及继续已准入部分的授权；不提供新生产路径的 Registry 准入，也不授权合并或正式发布。

保留既有 Spec 的业务范围和验收，不改 Authority：

| 输入 | Git identity |
|---|---|
| 开工时远端最新 main | `25d7c753933861bf37f06c15ace2fea7d3a43aee` |
| 开工 main Tree | `6114ae8842015fee6285a291ef6679711cbeb79a` |
| Spec Freeze：`spec.md` | `6959a42d6fd20070435ef0d7203e578b08ac288f` |
| 既有 `plan.md` | `1d291989df39a597f18243c2e0b233d838633b1f` |
| 既有 `checklist.md` | `b3782c9c28e42ff04bc7c27d1a3c2704a013e369` |
| 既有 `tasks.md` | `26cc4bf2f7adb6c5c3cf741fdeeacecd4cee7e7c` |
| 既有合同 Markdown | `d9a72fc373744fa39cebe34518cbe7377917faba` |
| 既有总合同 YAML | `bf05e22ca475575c230599e18459a41507753169` |
| 总产品需求 | `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` |
| 总体技术架构 | `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` |
| V1 产品需求 | `139cbe39153fcc5303b46a9d0f2b77e37a547030` |
| V1 技术设计 | `f84ed89710bf040500f520e5b6e82362c2cd5a26` |

核对期间 main 前进到 `9aa91fc00c3949d6874cdcbf607221c78363b4bc`（#341）。相较开工基线只增加 `AGENTS.md` 的专业素材使用规则，四 Authority、Phase 4 规格及生产代码、迁移、Registry 均未改变。工作树仅以 fast-forward 接入该治理规则。发布、法务、授权及技术接入问题分别记录，不把它们当作原始专业素材缺口。

## Existing delivery reconciliation

| 入口 / 产物 | 本轮核对结论 |
|---|---|
| [#333](https://github.com/pyxm1618/xiaoshuyin/pull/333) | 已合并，merge `d49697143a4e5104e5998a5e486fbca4faa2ef1e`。沿用版本绑定的可行性、确认、Task / Follow-up / pg-boss 原子激活入口。 |
| [#239](https://github.com/pyxm1618/xiaoshuyin/pull/239) | OPEN / Draft，Head `fb3f7d650723f66974b7c37cbd25ab1055d16ef0`，Base 仍为旧 `codex/phase4-t007-checkin-static-scope`。不整体合入旧分支。 |
| 旧 045 / 047 / 048 / 053 及 route / service / domain / contract | 相关基础已由 main 吸收，并有 056 / 057 / 062 的后续边界修订；不得用旧分支覆盖。 |
| #239 的两个旧迁移测试修订 | main 已保留按真实迁移 inventory 检查及精确 038 → 039 → 040 断言，使用共享 `tests/setup/migrations.ts`。不重复接入旧 helper import 或旧硬编码。 |
| `054_phase4_caregiver_checkin.sql` | main 有 EXACT Ownership 和静态 `checkins` 声明准入，但无 SQL。原候选是存储边界：强制 RLS、无 runtime DML/读表授权、不可变历史；不是已接通反馈命令。 |
| `phase4-caregiver-checkin-storage.test.ts` / inventory | 原测试尚无 main 文件，当前 Phase 4 inventory 尚未纳入 Checkin；接续时保留准确 schema / ACL / migration 断言。 |

## Production ownership and handoff

已有 Phase 4 的精确 route、service、domain、contract、054 和 queue adapter 归属，以及共享 authz / authorization / idempotency / OpenAPI 归属，以受保护 main 的 `.specify/implementation-ownership.json` 为准。测试路径和本记录不能授予生产路径权利；最终实际生产 diff 必须逐项通过最长匹配校验。

实现前须由 Planning AI 2 核对 054 的存储范围、不可变迁移要求、运行时 writer / reader、Safety 消费及完整 Review 所需的真实路径。缺少准入时列具体路径、负责工作线及缺少的批准，继续已准入部分；不在实现 PR 修改 Registry 来自授权。

只读迁移预留核对在 `2026-12-02T22:09:27Z` 覆盖 417 个 origin refs、77 个不同 Registry blobs。071 已预留为 `db/migrations/071_ai_task_runtime_lifecycle.sql`，不能占用。072 当次未发现占用，仅是库存观察，不是准入。

## Fresh baseline verification

- 独立容器：`xsy-t007-closeout-20261203-pg`，PostgreSQL 18.6、pgvector 0.8.7；使用 CI 同一固定镜像 digest `5895949dfcdf308eb0cd31c950c93c14895c77f33fbedfecf1fa511ab1d4bcd2`。
- Node.js 26.13.0、Bun 1.4.4、`bun install --frozen-lockfile`。没有复制原工作目录的 `.env` 或使用真实家庭身份。
- application / migrator 均 `NOSUPERUSER NOBYPASSRLS`，应用无 DDL 权限；测试管理员仅用于隔离 bootstrap、断言及故障注入。
- 开工 main 的 `bun run db:migrate`：67 new、0 previously applied。
- 原 T006 验证命令：`bunx vitest run tests/db/phase4-caregiver-plan-execution.test.ts tests/db/phase4-caregiver-followup-queue.test.ts tests/domain/phase4-caregiver-action-plan.test.ts tests/integration/digital-use-canonical-no-model.test.ts`：4 文件、121 passed、0 failed、0 skipped，113.90s。
- 上述是已运行的原 main 回归，不是新 T007 的验收，也不把既有 Fastify injection 记为本轮要求的真实网络 HTTP。
- 开工 main 六个正式检查均 success：CI run [46974226658](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46974226658)、Spec Governance run [46974226665](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46974226665)。它们不能替代新候选 CI。
- main Ruleset `27341100` 为 active、strict six checks、review-thread resolution、禁止 deletion / non-fast-forward、无 bypass actors；人类 GitHub approval 不是门禁，独立 AI 审核仍需针对新候选。

## Delivery status

Planning Freeze / Audit 1：待独立规划核验。新实现 / T007 验收：尚未交付。独立 Audit 2、新候选 CI、Owner 合并、post-merge readback：待办理。任务完成 provenance：未登记。生产发布、适用发布 / 保护 / 法务 / 授权 / 真实平台证据按各自现状登记，隔离夹具不提供生产批准。
