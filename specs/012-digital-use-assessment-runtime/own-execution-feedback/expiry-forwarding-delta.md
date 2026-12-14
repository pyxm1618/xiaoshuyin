# 098 · EF-03 合规期限传递的有限规划复核

2026-12-14，独立 Planning AI 2，有限 Audit 1 **PASS**。复核 #458 已有整改 `060245e6..f095c30935ef1952adf3295938c2faafb1478c3a`，以本次记录补充原计划第 39–43 行的路径范围。原冻结文本未改。本次为整改后的路径差量核定。

原 Spec `c0dc77f1243c68206af6cf32658914e7c2207c99`、Plan `45f474529c296124d615c0f48af93c34ff9361cc`、Checklist `982432e24aaeec93b83506e32f55453824099de6`、Tasks `a4d32cf2f62aab25fd7497b965d8bce6e1873ccb` 和原审核 `7e578d7821d77f9b3292c46722315de428c243ac` 保持有效。FR-1、FR-4、FR-5 要求读释放、写提交与旧键重放时资格仍有效。

仅补充 `apps/server/api/src/services/digital-use-assessment.ts` 中的四行替换，核定 Blob `0ead69ba4107c5d5179bfd0362f9e67c96d467d2`。Main 的 `digital-use-assessment-service` 已将该文件精确登记为 012 与 002 共享。098 绑定中已列入 012。未新增路径授权或转移 002 写权。

仅允许 `assertAssessmentCompliance` 与 `assertBoundAssessmentCompliance` 逐层返回已有 `assertAssessmentComplianceRead` 的 `Date | null`。原目标解析、资料锁、政策锁、评估、拒绝分支和顺序均保留。仅本人反馈使用已有合规期限，不能由请求方替代，不能重新推算或延长。原来仅等待校验的调用方仍按原有拒绝逻辑处理。不得据此扩大其他节点、用途、资料范围或公共合同。

验收沿 EF-03。保持会话与合规期限独立有效，数据库时钟越界时读及重放无正文，提交失败不留记录与回执。补核重绑及有效期限的实际结果由独立 Audit 2 负责。本次不签发功能验收、合并准入或生产授权。
