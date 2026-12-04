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

## Audit 2 修补（待精确后继候选复审）

独立 Audit2 对 0af2ac5c 给出 A2-01（正确MAC下重复key/数值digest被接受）、A2-02（T007签名/截止/撤权专属证据不足）、A2-03（Safety状态/非匹配集合证据不足），不判PASS。

已保留新增 EF11 RED：全新库正确签名的 duplicate protocol 实际得到201。仅054追加段增加 raw envelope/requestCanonical `IS JSON OBJECT WITH UNIQUE KEYS` 和嵌套digest string类型检查。未改旧checksum、prefix、ACL、发布/安全gate。随后新实库 GREEN 覆盖：重复key三层、numeric digest、scope/hash/xact矛盾、三域错用、MAC全部32字节、跨连接、退休key、数据库实证阻塞后越过key/release/protective截止与零残留、正常control成功。真实logout两种锁顺序亦实证：report-first最多先提交一次然后撤权，logout-first零写。

Safety追加实库对照：全部7种Task state、created/retry/active和completed/cancelled/failed job、同Case SUPERSEDED旧Plan、错误revision/key/额外payload job不动；原Hold重放不改取消时间。不是通用Task writer或外部通知验收。

最新完整定向回归：8 suites **175/175 passed / 0 failed / 0 skipped**，原始输出 `resume-final-regression.log`。OpenAPI库存按原已冻结三操作/18 schemas显式追加；原不允许Review/GETcheckins的边界保留。

首次完整本地 `verify-all` 真实FAIL：旧OpenAPI库存三断言失败及未提供GitHub run provenance的pgvector probe，不把本地当GitHub运行。需后继候选CI原始canonical输出和精确Audit2复审；不得据定向175项称EF17完成。

CI f5e5dca9 的五项成功，Integration canonical FAIL：4729 passed / 7 failed / 29 pending。七项均为旧精确库存未纳入本冻结交付：两条SECURITY DEFINER inventory、两条Case operation inventories及三条migration vocabulary。随后仅按原冻结三操作、六函数/ACL和两词汇追加；历史absence条件按真实054应用记录判断，原精确相等及旧Slice delta不变。定向6 suites **67/67 passed**。跨域MINOR已按真实057 root-key、062 validation协议派生、051 Professional key/message格式修正。此轮不改任何生产文件；最终CI与原独立Audit2须对后继Head复核。

- 09：完整 CASE_OVERALL Review open/read/complete、CONTINUE/ADJUST_PLAN/REASSESS 的可信 completion basis 与受保护过渡仍 OPEN；真实 Review storage/forward/static/Case owner/write-action 准入未取得。
- GOAL-R：原目标与基线/保护条件的真实复核、Review 决策及下一步确认未闭环。历史/反馈不能替代其整项验收。
- worker 精确 package/entry/role/current-gate/dispatch 未准入、未实现；取消数据库 job 不证明外部提醒已停止。
- 发布/保护事实 fence、适用 Legal/Consent、真实平台/生产批准各自独立；无生产批准。任务 provenance 未登记，Owner 合并未授权。
