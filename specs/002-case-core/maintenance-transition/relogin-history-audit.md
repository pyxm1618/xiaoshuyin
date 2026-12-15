# 039 重登与历史读 · 独立 Audit 1 / Planning Freeze

2026-12-15，Planning AI 2。有限规划 PASS。冻结 relogin-history-spec.md Blob 73021d90c7eb3292d10bba7691c843c6019e8f19，relogin-history-plan.md Blob cd414003f5f4abe3f5605406cb6c1acb3b70ccdf（含 Checklist、Tasks、Analyze 及增量验收）。原 analysis.md 四个绑定已核未变，verification-delta 继续适用。四权威身份同增量 Spec，长期历史边界与 V1-X07 一致。

核对 Main 3ae6eecf3d0ff5bcdfaed483ae61a4920ecffa93 是候选 26426f131a83dd659bc053ad72a0a6ca95c4dace 的共同基线。Main 的 .specify/implementation-ownership.json EXACT 与 phase4-t007-review-complete 绑定均覆盖 phase4-caregiver-action-plan 原写者的六条路径。

- apps/server/api/src/routes/caregiver-action-plan.ts
- apps/server/api/src/services/caregiver-action-plan.ts
- apps/server/api/src/openapi-spec.ts
- packages/contracts/src/caregiver-action-plan-schemas.ts
- packages/generated/openapi.json
- packages/generated/openapi.d.ts

增量按 Mode A 留在原 PR。原 101 准入条件不变。验证仅沿原计划和差额所列测试、库存、等价脚本。无需增授域层或数据库写路径。

062:68 单案 ACTIVE 唯一，域层 caregiver-action-plan.ts:363 再限家庭、本人、CURRENT 行动计划。076:238–259 的签名函数限定原计划、家庭、案、本人和 CASE_OVERALL，按原序返回原快照。101:328–339 校验保护依据，513–548 同事务生成带新案版本的维持完成快照、更新主案和插入维持记录，582–639 提交时校对 v1/v2、摘要、证明消费、回执、维护行和事件。故可依赖已提交快照，加服务层唯一匹配即可，无需借用 101:666 会因到期拒绝的当前读取。原候选服务约 2000 行在到期时拒绝，需按计划分离披露。

仅冻结增量规划。工作树先行未提交改动不计入证据或追认。Owner 授权单列，独立 Audit 2、实际验证、CI、微信联验和发布均未由本审签发。
