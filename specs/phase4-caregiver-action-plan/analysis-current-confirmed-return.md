# Phase 4 下一次回访｜Analyze

复核基线为 `af60173aefcf3540dc4f3cf3181c141ac80b74c9`。决定本场景的 076 与 #370 已验收 Main `0feb3d9c` 相同。#414 回访变化限于本版首述后的起评选人，仍没有 Plan ID。 [#370 实际验收](https://github.com/pyxm1618/xiaoshuyin/pull/370#issuecomment-7606716354) · [冻结 Spec](spec-current-confirmed-return.md)

| 对账 | 现有入口与判断 | 后续证据 |
| --- | --- | --- |
| R01 时间与来源 | 053 日程表 owner-only。076 的 `app.read_caregiver_followups(case,plan)` 只读已知 Plan 的历史，省略 timezone、Review 及创建来源。原签名 Review reader 回快照，`planSnapshot.reviewAt` 属原 Plan。真实 CONTINUE 在 076 写入 `due_at/timezone/review_id/review_version` 和原子效果，才支持本次精确时间。新函数只投影该确切行，原两个 reader 用于各自原合同及披露。 [076](../../db/migrations/076_phase4_caregiver_review_complete.sql) | NR1/NR3 |
| R02 当前性与取消 | CASE 主案、状态及阶段，Plan 版本/状态，Schedule 的实际最大 revision 与来源各自核实。081 切主案、083 关案和 076 OPEN 会真实取消相应行。旧行仍可精确历史回看。新安排先替代旧行，再判其是否为受准入的 CONTINUE，避免识别“最近一次 CONTINUE”后倒退。 | NR1/NR2 |
| R03 披露与边界 | 继承 Phase 4 的 CASE_READ、当前 Family 管理作用域、本人确认与原 Goal/Review 来源读取。资格不足的 Case 延续原错误，已获准 Case 的不可披露来源只显示 UNAVAILABLE。已完成写入的签名只证明原事实，读取按当前授权，避免引入恢复资格或临床决策。 | NR2/NR3 |

085 已存在，#416 的 086 有 Main 精确归属及实际候选，#413 的 087 绑定已冻结规划。核当前 Main、注册表与开放 #413/#415/#416/#417/#418 的具体差量，088 未见占用。拟在本 Draft 申请 `db/migrations/088_phase4_caregiver_current_confirmed_return.sql` 单一 EXACT。簇内两个 Plan 共用部分服务和生成合同，按实际实现入口顺排。 [#413 冻结](https://github.com/pyxm1618/xiaoshuyin/pull/413#issuecomment-7606765839) · [#416](https://github.com/pyxm1618/xiaoshuyin/pull/416)

仓库允许两份各自通过 Audit 1 且依赖清楚的有限准入同 PR。#413 已有冻结候选和正式六项，合并申请会改变其受检候选并等待 #418 的检查。因此本案沿独立 Mode B，保留 087 的现行窗口并续 088。#418 工程正例依赖已发布的 076。087 实现只影响之后可加跑的恢复来源联验。 [仓库流程](../../.specify/README.md#slice-delivery-workflow)
