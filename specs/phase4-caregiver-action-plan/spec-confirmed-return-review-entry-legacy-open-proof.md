# 已约回访的复盘入口核对旧未结算记录

**阶段** #425 的有限技术补件，Mode B Stage 1。归属原 Phase 4 家长行动计划。
**基线** Main `0936da22c0b6a08b42bef76d7ac9b20ae168c1b3`，实测候选 `0aad95735ed2fe17adf5e492bd6da5dedd6da46b`。

#425 独审与开发各自实测了同一差异。历史允许的 RO14 未结算 CASE_OVERALL 行存在，开启快照为空。076 的读取在该行存在和无行时均返回空值。#425 新视图据此返回 SCHEDULED，而原 OPEN 按 073 的同案未结算判据拒绝，返回 409 `REVIEW_ALREADY_OPEN`。现行 RO14 也验证该库存保留、原历史读取没有可披露快照、原 OPEN 仍拒绝。
[RO14 合同和负例](https://github.com/pyxm1618/xiaoshuyin/blob/0936da22/tests/integration/phase4-caregiver-execution-feedback.test.ts#L432-L448) · [076 原读取](https://github.com/pyxm1618/xiaoshuyin/blob/0936da22/db/migrations/076_phase4_caregiver_review_complete.sql#L262-L280) · [073 原 OPEN 权源](https://github.com/pyxm1618/xiaoshuyin/blob/0936da22/db/migrations/073_phase4_caregiver_case_review.sql#L519-L532) · [#425 调用点](https://github.com/pyxm1618/xiaoshuyin/blob/0aad95735ed2fe17adf5e492bd6da5dedd6da46b/apps/server/api/src/services/caregiver-action-plan.ts#L2047-L2057)

## 有限准入

- 在原 #429 的准入候选登记唯一新增的 EXACT 生产路径 `db/migrations/091_phase4_caregiver_confirmed_return_pending_review.sql`，归既有 Phase 4。它只提供 #425 新入口需要的受保护、同案只读凭据。沿原签名 `CASE_READ`、当前会话、获准确切 Case 和本人 Plan、原 RLS 与事务锁边界。复用原 OPEN 对同一 Case 任何未结算 CASE_OVERALL 的阻断事实，保持其它复盘 scope 独立。新凭据不扩大应用角色的基础表或快照权限。
  **追溯** U15、V1-C10/C11/C15/C16/C20/C28，V1 技术 §§6.7、9、28.4。
- 在可信读取边界可区别无未结算记录、实际存在的旧空快照占位、实际存在且有快照的未结算复盘。只有已证明无阻断记录才可沿原有门槛给出 `CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY` 的开启目标。同案占位或已开记录均不给目标。空值、无法判断或失权不构成无阻断证明，技术故障沿原错误合同。公开视图不增加告知具体行、内容或来源的字段。已有可披露快照仍从原 Review 读法获得。保持 076 和所有已应用迁移、原 POST 逻辑和报错先后、原随访历史、默认回访暨任务找回查询及严格合同。
- 受保护 Main 的 SQL 已到 088，无未落地且已经授权本用途的更早 Phase 4 准确路径。#426 的 089／090 各按已登记用途推进。091 的规划和准入可随原 #429 并行，实际迁移按合流窗口与真实前驱顺序验证。092 按负责人的现行排期留给 038，原 WAIT 的单独迁移预留同步到 093。用原 runner 和真实文件执行，不加入占位或重编号已应用迁移。
  [089／090 合窗记录](https://github.com/pyxm1618/xiaoshuyin/pull/426#issuecomment-7638985089) · [正常迁移顺序及校验](https://github.com/pyxm1618/xiaoshuyin/blob/0936da22/scripts/db-migrate.mjs#L475-L551)

#425 的两份规格与四份规划工件保持原冻结，以下 Blob 已在冻结 Head 和实测 Head 逐项对账。仅补被 RO14 暴露的内部权源与直接验证。
[原 #425 独立 Audit 1 / Planning Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/425#issuecomment-7638799703)

| 原冻结工件 | Git Blob |
| --- | --- |
| `spec-confirmed-return-review-entry.md` | `d4f54671b178ef7cf8540bbac3dcfcead7232a7d` |
| `spec-initial-active-plan-return.md` | `886da52b685a6ffa5cd09cbf9d7745b917b9c5ae` |
| `plan-confirmed-return-review-entry.md` | `16e0a25ba06121cd5ffddf3fca776ba10ac2b12e` |
| `checklist-confirmed-return-review-entry.md` | `3caaf03ae6fe429b1da625290c7ba2317218d4d2` |
| `tasks-confirmed-return-review-entry.md` | `dd5c30f2bf26875c13e583eb13536a401214302e` |
| `analysis-confirmed-return-review-entry.md` | `99b5377e2728150a935e25ea6b2983fdf10d220a` |

## 直接验收

1. 沿现有 RED 保留合法 RO14 前置。用真实历史前驱安装和正式 migrator 建库，正常业务产生 CONTINUE 回访，再按已交付 RO14 方式保留一条合法空快照库存。用实际 runner 正常升级，真实 TCP 与 PostgreSQL app role 核对新 GET 从错误的 SCHEDULED 转为原合同的 UNAVAILABLE，原 OPEN 保持 409 `REVIEW_ALREADY_OPEN`，旧历史仍按原披露读取且该行原值保留。
2. 用实际无阻断记录、旧空快照占位与原业务 OPEN 创建的真实快照作对照。验证真实另案或不同 scope 的库存不影响本案，切换、版本或当前权限变化、权限失效及数据库失败各按原门禁。并发时按当前可信读取边界决定目标，原 POST 仍独立重验且保留原报错先后。GET 前后核对 Case、Review、Plan、Schedule、job、审计和回执，零业务写入。
3. 以正式 runner 验明正常全新安装、保留合法旧行的前驱升级及同库重跑。对账已应用旧迁移 checksum、原读取及相关 ACL，真实环境不可用时保留对应未验证状态。原 #425 六件及已通过的无关范围随原记录，独审核对修补及直接影响。
