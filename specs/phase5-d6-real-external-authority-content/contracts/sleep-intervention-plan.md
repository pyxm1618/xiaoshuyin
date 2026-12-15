# Phase 5 D6 T011 · 单项编制与受保护使用计划

基线 27d0dbf1d9b5a2456fa4d7c23ec1f8a0af01ffd1。继承 D6 T011、D6-03/04/05/09、V1-D42、016 与 017。范围见 [冻结规格](sleep-intervention-spec.md)。四权威依次约束数字使用范围和未知结果、§12.1 调度及专业发布边界、V1 §2.6–2.13 与 Case A、V1 技术 595–603 和 2328–2350。不改调度、数据库、API、原任务状态或专业规则。

## Plan

**独立交付 S1、S2 及 S3 已有拒绝路径。** Mode A。下列应用文件由 016 按 intervention-service 前缀绑定，须由原 016 写方明确交接后实施。D6 负责本 contracts 下可执行编制入口、测试及后续 app.ts 装配。按实际生产文件提交 change-binding，不把 016 权限转给 D6。若交接未到，可独立完成原文核对、字段清单和既有接口测试。无新增准入。

1. contracts/prepare-sleep-intervention.mjs 从显式本地原稿及冻结摘录读取，按规格的 XML 规则验证 Git Blob、段号集合、逐字值和字段引用归属。复用本机解包及 XML 解析，不引入运行依赖。输出可复查 JSON，逐字段列出处、可采用原意、缺项和阻断步骤，区分原始材料、定义及个案事实。缺依据只产编制记录，错引或漂移报文件和段号并失败。真实 30 段随交付生成并复验，不能仅测通用样本。
2. apps/server/api/src/services/intervention-release-verification.ts 提供受信内部调用。逐项核对编制记录与待提交语义、来源集、范围及版本的一致性，拒绝缺失、额外或错配字段及示例升级。沿用 prepareInterventionDefinition、createInterventionDefinitionCandidate 和 successor 的规范摘要、Staff 身份、资格、幂等及事务。写入只到 CANDIDATE，输出准确引用供下一次独立操作。无资格不能写。不得把文件读取或报告本身当授权。
3. 016 requestInterventionProfessionalReview 固定拒绝。按 tests/support/protected-publication.ts 所验证的 017 正式服务链，由获准人员分别调用 createKnowledgeCandidate、recordKnowledgeReview、releaseKnowledgeVersion，修订产生新版本并重新批准，退役走 retireKnowledgeVersion。不得由编制程序自动执行。核验服务读取可信精确记录，要求定义正文与引用、场景包、Knowledge 身份及版本、内容及来源集摘要、reviewer、资格范围、proof、制品身份一一对应。拒绝零条、多条、过期、失效和已撤回。独立资格及批准依赖齐备才组合 composeInterventionProtectedUseLedger，在 acquire 内执行 verifyProtectedInterventionUseMapping，缺依赖不给业务回调。返回现有受保护调用能力或明确缺项，不发可重用通过票据。
4. 由既有家庭入口在同一授权 RC 事务取得 072 保护，结算后释放，保持 Staff、资格和批准撤回顺序，拒绝或回滚无业务残留，提交结果不明不得重放写。保留原 RR 消费。实库正例从编制服务产生的定义经 017 到原受保护消费回调，不能只比较静态摘要或测试专用 ledger。
5. 真实来源履约且获准收录后，由对应所有者分别核实 professional-knowledge-binding 与 PRODUCTION_DIGITAL_USE_INTERVENTION_INCLUSIONS，再由 D6 在 apps/server/api/src/app.ts 的 registerCaregiverActionPlanRoutes 传入受信依赖。维持 caregiver-action-plan.ts 两处直接核对，禁止覆盖生产清单。U07 按技术 2328–2350 顺序逐步重验至激活。缺发布仍返回 NO_RELEASED_INTERVENTION，草案拒绝失配。现阶段不修改收录或默认依赖。

## Checklist · 需求质量

- [x] A、B 原稿及位置可重复核验，样例与规则可区分。A1838 说明主观感受的重要性，不能替答来自 V1 参与及来源要求。B529 未回答时长，沿 D42 保留。
- [x] §2.7A 逐项编制边界如下。未定项阻断正式定义，缺家庭事实阻断适用，缺批准阻断发布及使用，不能相互填补。

|字段|已知依据及缺项|
|---|---|
|代码、版本、专业来源、审核状态、角色及时间|A/B 定位为出处。代码由资产方确定，版本由 016 产生，评审事实只读 017 真实记录|
|目标机制、理由、适用条件、理解依赖、支持证据|A1685–1686、1843–1844 与 Case A 支持睡眠及催促问题。需明确适用判据及依赖，并绑定本案事实，不能仅按时长或设备推断|
|年龄发展、禁忌、组合冲突|未给本定义边界，不设默认年龄、无禁忌或任意并用|
|步骤、参与同意、负担阻力|A1711、1724–1727、1756、1758、1760、1762、1767、1782、1844 支持家长少催促、共同讨论与调整。实际作息和参与须本人提供，分数不作门槛|
|基线观察、可观察变化|A1791、1799、1807、1815、1838 及 B218、316 分来源。关联 Goal 入睡、冲突及使用变化，保留必要学习联系保护，未核定值域与改善标准|
|不利信号、复盘窗口和判据、停止重评安全转介|A1823、1828、1831、1832 支持修改或继续和记录频率。睡眠更差及冲突升级须保留，不据此生成判定阈值、窗口或退出规则|
|维持附加规则|B97、100、527、529 不能给出通用措施和期限。稳定、复发、重入及检查点依规格待定|

## Tasks · T011 内按依赖执行

- [ ] S1 离线编制及 016 候选服务。 [REQ:D6-03,V1-D42,D6S1] [VERIFY:tests/unit/sleep-intervention.test.ts 原稿 24+6、错引、漂移、漏项、示例误用均逐项断言；tests/db/sleep-intervention.test.ts 不完整零写、完整合成候选幂等及 successor 不改旧版]
- [ ] S2 以上述候选对接实际 017 和 072。 [REQ:D6-03,D6-04,D6-09,D6S2] [VERIFY:tests/integration/sleep-intervention.test.ts PG18 正例提交、逐项错版、缺失重复、Staff 失权、退役、撤回先后与回滚，查库核回调次数和最终行，复跑 intervention-protected-use 及 concurrency]
- [ ] S3 先测空收录和默认拒绝，真实装配待精确批准及收录。 [REQ:D6-05,D6-09,U07,D6S3] [VERIFY:同套件真实 HTTP 验证无发布与草案拒绝，另以隔离合成收录验证同案选择、草案、可行性、激活，各阶段撤权或 Safety 中断不得继续]
- [ ] S4 等 #470 正式同源接口再做联验。 [REQ:U15,V1-C10,D6S4] [VERIFY:同案执行至复盘、采集、重登及维持的 HTTP 与 PG 断言如下]

U15 用同版本定义及 CaregiverReviewRulesResolver.readProtected，在事务内核规则与标准摘要。本人逐保护条件采集获准 OBSERVATION，重登可选仍有效的非最新项。校验 protectionEvidence 逐条件互异且同成人、案、方案、复盘、有效期。漏项、错绑、CHECKIN 替代、恶化、规则或资格撤回均不得新增维持记录。保留三种 COMPLETE 与 WAIT，独立 ENTER_MAINTENANCE。按 #461 以 Case 读 FULL_HISTORY 根 planVersionId，再读同方案 MAINTENANCE，核同次 ETag 和 review.id。自然到期瘦行止于历史，失权清空。不得用直插观察作为采集证据。

## Analyze

S1 的真实可交付是逐字段编制和确定性拒绝。独立合成完整样本须穿过应用服务、实库和正式消费接口。S2 技术成功不会填补资格、批准来源及使用期间撤回保证。S3 未收录无法由装配单独打开，S4 在本基线没有 #470。保留这些未完成状态并分报合成、真实发布、家庭联验。实施时先见失败再通过，核实际用例数及跳过项，运行 bun run verify-all 和两项本地治理，另需精确候选独立 Audit 2。无产品歧义需新增判断。
