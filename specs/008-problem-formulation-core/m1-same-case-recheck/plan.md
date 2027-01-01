# M1-1.3 Plan — 008 同案重核的唯一中央写入
当前仅为 Planning Freeze / Audit 1 候选；非已经开发、审核通过或发布。Plan 基于四个精确 Spec Blob：008 子规格 1d95fd7bcb50c39b4e6966b3df8ee96a8f7cb655 / 根 943a27c310e17c0b085d82599d19539b7fc950ae；012 子规格 b5802bd6d6ebe9f3747dba9bcd5b482b868ded32 / 根 a9250a881fbbda287653d9f11c5081e61152ad0e。基础 integration 1cbd92bca6a657c62c54e7cc9ac2cb386d3fca50；#526 d83a6dce06918334ca1ad3ef7f89fe4a6790a9bf 未当正式依赖合入。仅 Phase 1–2。

## Upstream Traceability
U06、V1-C02/C03/C04/C22/C32，01003，技术 §6.7/12.3B.6/23/28.3，产品 §2.4/2.5、L5321–5328；对应 M1-PF-01–05，跨端 [M1-DU-01–05](../../012-digital-use-assessment-runtime/m1-same-case-recheck/spec.md)。A2010、A3000/A4001、ConfirmGoal 是最终验收下游，不是本中央组的新实现范围。

## Constitution Check
Mode A：既有 registry 中 `apps/server/api/src/services/problem-formulations.ts` 的 `problem-formulation-command-service` 规则授予共享 008/012 等既有归属。本组由 008 负责；禁止新增迁移、SQL 写者、生产路径、幂等动作枚举、公开 generic Review/Start/Present/Reassess，禁止修改 Docs、专业/发布/授权规则或前端。唯一中央服务内聚；同 PR 的明确 change-binding 选已授权 008。保持旧测试、清单身份、业务门禁，不改原 #526 或抢占 #490。

## Implementation Plan
**独立组 C01 可在原 integration 直接推进（正式 Planning Freeze/Audit 1/授权后）。** 已比较两树：`problem-formulations.ts` (b02d7a6784bd0bb959fc8deede313eec0c8a6ee0)，`packages/domain/src/problem-formulations.ts` (8ab30686e3df3ed251d482b0571e2b60154c4b4d)，`packages/domain/src/idempotency.ts` (3d24404508affe1fd04e0fb1c17d20b92694d340) 与原 central review-state-authority、same-transaction、idempotency 测试均与 #526 blob 一致；只改首条 service，不借机改两个 domain 文件。独立测试用该基线已有的受控 real owner 命令制造同案旧理解待复核，走普通 PostgreSQL 角色；不冒充 012 新版四组同案功能。增量完成后保留准确 commit/证据，合入 #526 的实际依赖完成后再核差异并做受影响组合测试。

中央事务入口：在 `problem-formulations.ts` 增加内部 `recheckDigitalUseProblemFormulation` 的候选无关命令壳，供唯一 012 服务调用，绝不直接向 HTTP 注册。复用原 `resolveProblemFormulationReview` 的受保护 material-change 落库 helper（允许提取为同事务共享私有 helper），保留原内部 resolve 的参数、hash、响应、旧语义。内部新命令只接真实认证/受权 scope + 所见 Case、01003 node、旧 formulation id/version + `Idempotency-Key` 及 012 受保护的候选 supplier；supplier 不能是用户提供。复用 `PROBLEM_FORMULATION_REVIEW_RESOLVE` slot，给新请求 hash 独立明确域标签 `DIGITAL_USE_01003_MATERIAL_RECHECK/v1`，绑定 actor/account/Person/Family/Case、场景/target、期待 Case 版本/01003 修订、旧理解 id/version 和意图；不把可变候选加入其请求 hash。不得在已持 Family/Case 锁后以另一连接创建内层事务。

1. 单次 `withRlsTransaction` 使用真实账号/人/Family 与 FAMILY_MANAGEMENT 用途。先核可见范围和 CASE_CORRECT_PROBLEM_FORMULATION；012 也必须核 CASE_RESPOND_ASSESSMENT_SCENE。取得候选无关 idempotency slot/key（原 `acquireSlot` / `executeIdempotentBusiness`）；Family→Case→current formulation 的原锁序，在同一事务及既有依赖锁/版本围栏内确认现行权限、风险、适用用途、目标人和场景、旧理解及回调供应资格。入口预读不授权。持锁后的 supplier 重新读同案 01003、更正 lineage、全量受影响依赖和原确定性候选；无新的当下证据不得触发 material-change。队列/重入不得造成反向锁；不要先锁 Evidence 后去取 Family 或另起 pool。
2. 旧理解必须唯一对应当前 OPEN/GOALS 主案的 CONFIRMED/NEEDS_REVIEW，期待 Case 与 formulation/01003 精确匹配。对于旧受影响依赖，需要当前真实后继链（既有 `assertReviewEvidenceCoversAffectedDependencies` 能核 lineage，非单凭当前同案/字母匹配）。旧来源可访问与旧值仍 usable 分开；保留原 `assertFormulationSourcesAccessible` 保护；新完整 candidate 必须重新 `validateAccessibleFormulationContent`、处理人的 Compliance/Consent 与实际 mandatoryDependencies，核所有仍依赖的额外来源/合法性；不能以新 01003 消解无关撤权/来源失效。无合法 basis、缺失/分歧/严重分流、来源不可访问或授权不足即关闭本动作、保留已存回答。
3. 只在真实可重核时调用唯一原 material-change 状态写入路径：旧版 SUPERSEDED 保留；新 PRESENTED/CURRENT、supersedes_version 指向精确旧版；中央 GOALS→PROBLEM_FORMULATION 一次，实际人触发仅记“请求重核”，不冒充其提供候选内容、确认、撤销异议或专业来源。既有只证明首次 PRESENT 的来源认证不能复制成复核证明。原有人为补充与异议、材料仅剩类型等以当下可读真实来源分别表达；不造结构。事件、审计、状态及最小成功收据同事务、savepoint/失败全回滚。其它阶段、原公开 correct/dispute/confirm/reassess 语义不变。
4. 新动作同键合法重放核当前账户/身份/Case/用途及适用门，不要求已经被本次合法动作推进的旧版本仍现行，不重算候选、不开第二个后继。不返回可能已失效的缓存正文/旧来源。回执仅持久化必要 case/version/action；由 012 按现权重读场景响应，真实当前值可能已更新。异参同键拒绝；新键旧版冲突。原内部 resolve/Confirm 的旧 idempotency 协议与收据不得变。旧 GET current/context 按原遮蔽规则仍保护。交易未提交故障必须零部分业务写（含后继/相位/审计），提交后丢响应是结果未知，不能自发换键。
5. 新版仍需当事人单独用原有受授权的 current、corrections、dispute、confirm 或暂不确认；只有合法 Confirm 新版才能中央回 GOALS。若确实需回 ASSESSMENT，仅原合法 ReassessFromFormulation 经真实 basis。Case 其它状态尤其 PLANNING/EXECUTION/CLOSED 不被本有限路径减弱。

## Verification Plan
C01 test-first：现有 tests/integration/problem-formulation-review-state-authority.test.ts、problem-formulations-same-transaction.test.ts、problem-formulations-idempotency.test.ts（或本组新增针对文件），以受控普通角色临时 PostgreSQL 运行；红例锁定中央旧卡案不得直接推进，绿例实际新后继、中央版本/phase、事件及依赖；同键、异参、各权限/变更先后、回滚/保存点、旧内部 resolve 的可用性；复核本组证据不等于 012 四案已达。用锁定 Node/Bun，`bunx vitest run --allowOnly=false <本组实际路径>`、typecheck、guard:static；实际输出和准确工作树留证。不以测试数签产品通过。组合履历仍需 #526 合入后的 012 端点/Frontend/Goal 全链（见另一组计划）。最终正式 CI、独立 Audit 2、Owner 合并及合后证据在整候选上分别保留。
