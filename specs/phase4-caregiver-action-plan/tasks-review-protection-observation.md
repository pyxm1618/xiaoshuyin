# T007 保护观察任务及验证

原 T007 的未实施增量。按下列依赖顺序，每组保留准确 Head、Tree、实际运行命令和结果，失败不得登记通过。PR 1 正式合入且 Owner 开发授权生效后才可开始。

1. **合同和前驱** [REQ: PO1–5] 在 efdc35f6 与实施基线核对 003、073、076、093、101、所有实际新增迁移及准入。先证实新视图与写入缺失，冻结严格请求响应、动作及生成差异。[VERIFY: tests/integration/phase4-caregiver-review-protection-observation.test.ts 真实 HTTP 前后对照，额外参数、伪造主体或有效期、格式、401/404/409/422/500、同次 ETag 及 no-store，bun run openapi:generate 后核对两个生成件，再运行 bun run openapi:check]
2. **存储和授权** [REQ: PO2/3/5] 在 106 增加绑定、有限授权函数、词表和约束，接现有统一动作、003 写者及审计幂等。[VERIFY: 隔离 PG18 空库与已有主线升级，bun run db:migrate 后重复迁移无增量，bunx vitest run tests/db/phase4-caregiver-review-protection-observation.test.ts tests/domain/evidence-observation.test.ts tests/domain/evidence-provenance.test.ts，核对 RLS、应用角色权限、历史行不可追绑、错误主体、单条证据绑定、回执和审计原子性、回滚及 101 额外约束]
3. **当前目标与本人采集** [REQ: PO1–4] 在原事务接入按当前案定位、逐项定义、用途、双方、真实值和时间、可辨选投影及重放。[VERIFY: 上述新增 HTTP 套件覆盖规格验收 2 及 3，包括多轮同案、等待恢复、版本切换、年龄未知、无关系、同人、他人、未满十四仅管理许可、缺定义、失效、不可区分和非 KNOWN。双连接并发相同键、异载、撤权、完成、时效跨界、丢响应后重放，核 DB 与无侧效应]
4. **本人选择与 039** [REQ: PO1–5] 用预置已有可信关系的隔离合成账号、专用测试装配和真实应用角色，通过网络 HTTP 开复盘、写两条件且一项多条、清缓存重新登录、同案找回并明确选非最新，乱序提交，核 DB、v2 及获准维持回读。禁止途中改关系或域写目标观察。[VERIFY: bunx vitest run tests/integration/phase4-caregiver-review-protection-observation.test.ts tests/integration/phase4-caregiver-review-open-read.test.ts tests/integration/phase4-caregiver-review-wait.test.ts tests/integration/phase4-caregiver-review-complete.test.ts tests/integration/case-maintenance-entry.test.ts tests/db/case-maintenance-entry.test.ts，逐项核对错绑、重复、缺项、冲突、过期、声明或打卡替换、输出替换、无规则及三种原 COMPLETE、WAIT、旧 039 和历史授权回归]
5. **收敛** [REQ: PO1–5] 核范围、生成件同源、旧路径不变，分别记录合成证据及真实许可状态。[VERIFY: bun run typecheck、bun run openapi:check、git diff --check、两项本地治理检查及仓库要求 CI，独立 Audit 2 对准确候选，Owner 合并、合后核验与生产批准分列]
