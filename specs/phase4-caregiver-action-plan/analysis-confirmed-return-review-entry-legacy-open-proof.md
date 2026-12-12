# 已约回访的复盘入口核对旧未结算记录｜Analyze

Main `0936da22` 的 073 在同案任意未结算 CASE_OVERALL 上拒绝 OPEN。`reviews_one_unresolved_case_overall`、复合 Case/Family FK 及 FORCE RLS 已提供唯一范围。076 的 `SELECT case_overall_open_snapshot` 在合法 NULL 旧行和无行时同值。#425 `0aad9573` 的读在检查签名权限后消费这个可空输出。真实阻断不是缺 DTO。 [Main RO14](../../tests/integration/phase4-caregiver-execution-feedback.test.ts#L432-L448) · [076](../../db/migrations/076_phase4_caregiver_review_complete.sql#L262-L280) · [#425 原调用点](https://github.com/pyxm1618/xiaoshuyin/blob/0aad9573/apps/server/api/src/services/caregiver-action-plan.ts#L2047-L2057)

app role 原本没有 reviews 直接读权限。用有限签名读后在同事务判断阻断，覆盖 073 的行存在语义及现有错误传播。原 076 的读和 073 的写分别留在原用途，避免把新的存在性提前插入 POST 产生错误优先级漂移。只重新审核补件与直接影响。 [073 ACL 与索引](../../db/migrations/073_phase4_caregiver_case_review.sql#L95-L100) · [原 #425 规划冻结](https://github.com/pyxm1618/xiaoshuyin/pull/425#issuecomment-7638799703)

091 与 093 是独立衔接。本准入仅在同一窗口登记路径。实际 091 前驱按 Main 合并时的迁移、校验值和已承诺的 089／090 顺序核验，实施随原 #425 候选。 [#426 顺序](https://github.com/pyxm1618/xiaoshuyin/pull/426#issuecomment-7638985089)
