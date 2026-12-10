# Tasks — Slice 36 家长主动退出与个案历史

**Input** [Spec](spec.md)、[Plan](plan.md)、[Checklist](checklist.md)、四份 Authority。
**Gate** #401 的有限准入在 Main 生效并收到现有 Owner 开发授权后，开始唯一实施 PR。保留冻结规划；任务完成按既有登记规则取证。

## A — 可独立推进的合成家长有限路径

- [ ] T3601 [REQ:U16 V1-C11/C13/C18 FR-001/002/003] 复查实际 Main 的四份 Authority、Spec/Plan/Checklist/Tasks、083 精确授权和当前部署可消费的 Outcome writer/reader/表。记录 073 及出现时 076 的实际字段、可见性和 owner。核对不存在、无充分、陈旧/受限、真实失败的边界。仅在没有其他经批准结果 owner 的可证范围执行 UNKNOWN 路径。 [VERIFY:实际 Main/树/Blob、实际开放路径及精确读写清单、Outcome 查询边界，保存于 tests/evidence/case-caregiver-closure.json]
- [ ] T3602 [REQ:U16 V1-C11/C18/C20/C23 FR-001/004/006 AS-04/06] 冻结批准的 CloseCase 单操作 OpenAPI，先加严格 DTO、授权、输入拒绝、错误状态及旧 GET 无差量的失败测试；实现 §HTTP 的 schemas、closeCase route、可证成人管理主体的单一 authorize 接缝。 [VERIFY:bunx vitest run --allowOnly=false tests/architecture/case-caregiver-closure-boundary.test.ts tests/integration/openapi-cases.test.ts；bun run openapi:generate；bun run openapi:check；唯一闭案操作、既有三项读取 schema 与 operation 全量比较]
- [ ] T3603 [REQ:U16 V1-C01/C11/C13/C18 V1-X08 FR-002/003/005 AS-01/02/05] 083 新增事实和既有词表的精确增量，完成同事务 trusted writer、Case 边保护、私有来源及提交结算。写入事实/Case/审计/回执故障均整体失败。原 Outcome 保持，候选和无充分依据的区别精确留痕。先加未授权写入、单边关闭、重开、伪造事件/回执拒绝的数据库断言，再实现。 [VERIFY:bunx vitest run --allowOnly=false tests/db/case-caregiver-closure.test.ts tests/db/case-primary-switch-shared-vocabulary.test.ts tests/db/migration-atomicity.test.ts；migrator 成功、受限 runtime 断言、空库与已有行升级、失败账本和重放 0 new]
- [ ] T3604 [REQ:U16 V1-C06/C18/C20/C21/C25/C26/C28 FR-001/004/005 AS-04/05 SC-002] 以服务端事务组合真实 account/session、adult manager、Family、Case、精确字节幂等和版本。覆盖错主体、错 Family、过期/失权、Safety 优先、同/异键、同键异参、陈旧版本及成功回执重放权限；锁前后及序列化延迟以可控屏障采证。先加 HTTP 和事务负例，再接受信写入口。分别注入提交失败与提交已成但 ACK 丢失，同键合法恢复一次。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/case-caregiver-closure.test.ts tests/integration/safety-enter-hold.test.ts tests/integration/case-primary-switch-idempotency.test.ts；双真实连接、HTTP 和数据差异]
- [ ] T3605 [REQ:U16 V1-C13/C21/C23 FR-006 AS-06 SC-001] 用合成成人管理账号的正常创建/激活路径，结案后换新会话从列表/详情找到原 ID，用回访确认既有披露与无新执行目标。核对未授权/过期/跨家庭、原计划与历史、早期拒绝以及所有读操作零业务写入。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/case-caregiver-closure.test.ts tests/integration/case-return-read.test.ts tests/db/case-return-read.test.ts；记录实际闭案与三类 GET 差异]

## B — 随访联验和真实来源证据

- [ ] T3606 [REQ:V1-C01/C18/C25/C28 FR-003/004/005 AS-01/03/05 SC-001/002] 在 #400 最终有效 081 上验同一 Case 更新触发 ordinary cancellation，且只影响该案尚未执行的普通 schedule 与精确 job（含 active）。双连接跑 close/switch 先后、activation/Review 先后及 Safety 先后；使用实际落地 Review 动作，#370 若已落地补其三个实际消费者差量。确认需要时复用 081 的行锁顺序、完全失败回滚和已处理/其他 Case/Safety 控制组。 [VERIFY:bunx vitest run --allowOnly=false tests/db/case-caregiver-closure.test.ts tests/integration/case-caregiver-closure.test.ts tests/db/case-primary-switch-followup-cancellation.test.ts tests/integration/case-primary-switch-followup-cancellation.test.ts tests/integration/phase4-caregiver-review-open-read.test.ts tests/db/safety-concurrency.test.ts；081 exact Head/Main/SQL 及实测顺序]
- [ ] T3607 [REQ:V1-C03/C13 V1-X08 FR-002 AS-02] 取得原 Outcome owner 的真源正例后，用同案有效原值/版本/引用验证保留；用同案受限、已失效、错案、候选及故障证明准确区分。当前 Main 上原 owner 未定位，该正向证据保持 NOT VERIFIED。 [VERIFY:独立原 owner 的运行合同、同事务当前性及真实行对照；获准非生产环境中由原命令建立正例；tests/db/case-caregiver-closure.test.ts]
- [ ] T3608 [REQ:V1-C18/C25 FR-003 AS-03] 取得实际普通随访 consumer/发送契约后，在最后 provider 调用边界对精确 Case 与当前授权做并发验证。对已认领取数、关闭后才继续、关闭前已发出、授权竞争分别记录真实尝试/取消/UNKNOWN。该发送段当前 NOT VERIFIED。 [VERIFY:实际获准释放边界、同案脱敏 schedule/job 与 provider attempt 对照；验证关闭后无新请求；真实微信触达独立验收]

## C — 技术交付

- [ ] T3609 [REQ:U16 V1-C01/C11/C13/C18/C21/C23/C28 FR-001–006 AS-01–06 SC-001/002] 按项目现行 G1 登记新用例，复查读合同、实施范围、G1、正式候选和未满足的运行条件。记录独立 Audit 2、Owner 决定、合并后受保护 Main 的实际状态，以及单独的任务登记和生产批准。 [VERIFY:bun run typecheck；bun run guard:static；bun run openapi:check；bun run verify-all；GitHub 正式 CI+Spec Governance、两片 G1、精确 Head/Base/Tree/run/attempt、真实非生产证据]

## Dependencies & Execution Order

T3601 → T3602–04 → T3605。T3602 的契约/授权测试、083 事实设计及隔离回归可在获得有效准入与开发授权后自行推进。T3603–06 的完整真库成功路径只在 081 有效且精确接缝核对通过后成立，使用共享窗口原顺序。#393 无首组依赖，#370 只有在其实际合入候选时需补消费回归。T3607、T3608 分别等待真实结果 owner 与实际发送 owner。T3609 如实带上尚未验证的分支，不以合成或队列证据签发真实 Outcome、真实触达或完整 U16。

## Completion Contract

以正常 HTTP/SQL 入口、可重放的真库结果、现行验收范围和实际候选 Audit 2 为准。失败、跳项或未交付的 owner 路径显式留在交付证据。遵循 [登记与发布政策](../../.specify/README.md#delivery-task-registration-and-release)。
