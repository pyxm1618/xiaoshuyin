---
description: "Slice 35 bounded Staff outcome selection on already CONTACTED referrals"
---
# Tasks: 035 结果选择

T3529–T3532接既有T3528；四件尚待独立 A1，以下任务均未完成。所有测试只隔离、普通角色/回环。
- [ ] T3529 [REQ:U19] [REQ:V1-C26] [VERIFY:bunx vitest run --allowOnly=false tests/integration/referral.test.ts tests/db/referral.test.ts] 在原流程复现冷读只见CONTACTED元数据、旧CONTACT_SELECTION无结果依据。实施唯一显式OUTCOME_SELECTION与真实scope/source/权限/当前版本/获准短说明；保持先处理授权后事实、显示、最终复查与0业务写。
- [ ] T3530 [REQ:U19] [REQ:V1-C26] [VERIFY:bunx vitest run --allowOnly=false tests/integration/referral.test.ts tests/architecture/referral-boundary.test.ts] 真普通PG/TCP正反：两结果与原命令、可信完整失败组、一项掺入无权导致所有protected evidence均不读；确空/疑空、展示歧义、来源撤销与实并发、期限/超时安全释放、原CONTACTED/旧两POST不变；无生产许可、假外呼或全库读取。
- [ ] T3531 [REQ:U19] [REQ:V1-C26] [VERIFY:bun run openapi:generate + bun run openapi:check + bunx vitest run --allowOnly=false tests/integration/referral-openapi.test.ts tests/integration/openapi-semantic-equivalence.test.ts] 最终单者只合成当前单selector闭合union、真JSON/d.ts、受影响原strict检查和相反漂移反例，不换原冻结/allowlist/其他路由。给运营当时实际受理后端SHA、双blob和隔离候选适配。
- [ ] T3532 [REQ:U19] [REQ:V1-C26] [VERIFY:node scripts/update-g1-case-inventory.mjs + node .specify/scripts/validate-governance.mjs + node .specify/scripts/validate-change-governance.mjs + bun run typecheck + bun run guard:static + bun run verify-all] 按实际单035净差生成binding及G1，保存精确源和定向证据、全新独立A2。仅integration：准确正式CI、合并另签、合后CI再受理。不触Main、旧Draft、线上业务、在途C3/U03。外部T3518/T3519权源和运营证据并未完成。

### R2 / T3529 与 T3530 的限定补充（不新立任务）
T3529 按 R2 补显式单一 OUTCOME_SELECTION 案级来源就绪能力，置原 Staff 读授权后、逐转介读取前，同 tx 真实锁住完整覆盖和选择＋独立证据来源的现势证明、计入同一总截止/取消与结束复核；不新增公开 contract 字段或改变旧两个视图/两个命令。T3530 在同一普通角色真 PostgreSQL/TCP 对零 CONTACTED 与仅 ACCEPTED 的同案实施上列唯一验收组：有效真空200、仅注册/缺覆盖/两用途不完整/错scope/失效或阻塞/迟到503、无权按原拒、实际锁与连接释放且零业务写。复用 T3529/T3530 已有 VERIFY；独立 A1 只需回核本处真实执行条件及真库计划，其余R1审定内容继承。
