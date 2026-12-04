# #345 / T007 有界接续验证

范围：原 T007/F1–F5、FR-004–FR-006、U13/U15；冻结 Spec/Plan/Tasks/合同见 `specs/phase4-caregiver-action-plan/t007-planning-audit1.md`。不修改原任务 checkbox/VERIFY，不宣称完整 09 或 GOAL-R 销项。

2026-12-04 接续：保留 a90d3d3f 未推送 RED 提交与原 17 项未提交成果；外部证据目录保存原 binary patch、054 原候选副本。仅因真实依赖变更无冲突合入 Main d7ae2d18（含 #347），未重复实现其锁序修复。

## 实跑与根因

- 原候选实库/TCP 复跑：30 项中 16 failed、14 passed。共同根因是 054 definition `FOR SHARE` 触发 migrator 无 UPDATE RLS policy，恒读不到行；独立只读审查通过部署 body、数据库日志和 READ ONLY EXPLAIN 确认。保留同发布 owner chain advisory lock，改为 exact SELECT；没有扩大 policy/ACL。
- CURRENT 投影增加与写入相同的显式事务 fixture authority；生产缺真实外部 fence 继续不可用。
- 新增夹具修正依据：004 observation code 小写约束、现有 logout 204/no body、021 Staff GLOBAL grant→CASE assignment 外键、现有 ResolveRisk MESSAGE 证据，以及 Drizzle 原始错误 `cause`。不放宽业务期待、历史测试或生产 gate。
- 原 A5001/A5002 回归实证发现无 caregiver Plan 的 Hold 被新 consumer 不当阻断；054 添加 exact-scope 无 ACTIVE ACTION_PLAN 时 no-op，保留有 affected Plan 时全部严格 scope/抑制规则。
- 最新全新数据库 `xsy_t007_http_419034925d7846cea0f7b2e8dd4e3818`：68 migrations、独立测试密钥安装，7 suites **164 passed / 0 failed / 0 skipped**。包含 TCP feedback 22 项、Checkin storage、Plan execution、queue、canonical、原 Review 和 trusted commit。
- OpenAPI generate/check PASS；static guard PASS；治理 validator 与 19/19 自测 PASS。完整 verify-all、最终类型检查、新候选 CI、Audit2 尚待最终记录。

隔离 PG18.6/pgvector0.8.7，app/migrator NOSUPERUSER NOBYPASSRLS。修改尚未上 Main 的 054 后只用全新数据库验证，旧库历史/ checksum 不更新。原 3212 byte prefix 不变。

原始输出在本会话批准临时目录 `t007-closeout-evidence-20261203/`，包括 `resume-runtime-20261204.log`、`resume-runtime-green.log`、`resume-full-regression.log`、`resume-full-regression-2.log`、`resume-contracts.log`。最终提交身份、CI checkout/Tree/run attempt 与审计用 PR 阶段评论记录，不能将本说明当最终 PASS。

## 原始销项余项

- 09：完整 CASE_OVERALL Review open/read/complete、CONTINUE/ADJUST_PLAN/REASSESS 的可信 completion basis 与受保护过渡仍 OPEN；真实 Review storage/forward/static/Case owner/write-action 准入未取得。
- GOAL-R：原目标与基线/保护条件的真实复核、Review 决策及下一步确认未闭环。历史/反馈不能替代其整项验收。
- worker 精确 package/entry/role/current-gate/dispatch 未准入、未实现；取消数据库 job 不证明外部提醒已停止。
- 发布/保护事实 fence、适用 Legal/Consent、真实平台/生产批准各自独立；无生产批准。任务 provenance 未登记，Owner 合并未授权。
