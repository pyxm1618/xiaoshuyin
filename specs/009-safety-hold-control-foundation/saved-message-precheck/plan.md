# Phase 5 D6 T002 · 已保存消息检查计划

## Summary / 技术范围

按 [冻结规格](spec.md) SM-01–04、V1-C20/C21/C24/C25/C34/C35 和技术 §18.2、§27 实施。Mode A。009 本次仅使用 apps/server/api/src/app.ts 的 C2 工厂与内部编排、apps/server/api/src/safety/enter-safety-hold.ts 的事务守卫。纯校验如需分离仅放 packages/domain/src/safety/saved-message.ts，不导出新写原语。实现时参考 safety-preserve-persisted-hold.json 为实际变更文件提交独立 009 change-binding。无迁移、注册表、旧规格、HTTP、授权策略、保存端、运行时或 ResolveRisk 修改。

## Technical Context / SM-01 输入

在 createSafetyProductionService 旁提供内部 checkSavedMessage 操作，复用现有 C2 规则身份、runSafetyPrecheck、完成回放与 enterSafetyHold。既有 enter/resolve 输入和缺省行为不变。受信构造时单独绑定已验证的会话上下文和来源用途、版本化规则的读取及锁定能力。操作严格只收 caseId、runId、messageId。身份来自通过现有签名验证的当前会话及库内绑定，禁用仅解析 token、任意 actor、正文、结果、版本、operationKey 或 provider 参数。默认无用途依据及资产，禁止接到 buildApp 普通请求、保存回调或任务消费者。

读取事务 R 通过真实应用角色、FAMILY_MANAGEMENT 与当前家庭 RLS 仅查元数据。按 070/074 用 ai_runs.id、message_id、family_id、case_id、actor_account_id、actor_person_id、purpose 与 dialogue_messages.id、family_id、case_id、actor_account_id、source_person_id 对齐，限定 initial_statement_case_version IS NULL 及 030 历史形态 task_name IS NULL、FAILED、DIALOGUE_RUNTIME_UNAVAILABLE、completed_at 非空。要求唯一行。既有失败回执只标明保存来源，绝不重开。保存 case_version 固定为本次预期版本。操作键用独立命名域和规范化账号、本人、家庭、Case、保存版本、run、消息元组的稳定摘要，排除会话和可变规则。禁止其他入口冒用该键取得异源回放，校验回执 Case 及 Risk Event 对应来源和决定版本。

## Constitution Check / SM-02 两次保护

R 和使用事务 U 都按 Family → Case → Account → 绑定及合规依据 → 来源与规则顺序锁定。U 的 HOLD 分支先按既有命令取幂等槽。使用同一事务 client，遵循 messages.ts 的 SELF_IDENTITY、assertIdentityContextMatches、getAccountById FOR SHARE、hasAuthenticatedSessionAuthority、会话本人和 exp，再恢复并验证家庭上下文。锁定 persons.account_id、family_members 及当前主体 person_compliance_profiles（参照 intervention-protected-binding 和 caregiver-withdrawal-history 的 FOR SHARE NOWAIT），重验 requireCurrentFamily、对应 Case 可见性和原消息读取授权 requireFamilyAction(CASE_READ)。这是取得该来源的边界，系统进入 HOLD 仍由决定授权。锁冲突、不可见、缺项、失效、未知一律停止。

参照 packages/domain/src/repository.ts 的 assertEvidencePersonProcessingAllowedForPerson，锁内使用 getConsentRecordForGate、assertMinorProcessingAllowed(personId, CASE) 和当前 notice hash、notice version、CURRENT_GUARDIAN_CONSENT_POLICY_VERSION 核实链头、evidence_valid 和授权决定。逐项核对有效 profile 的人、年龄依据、minor_mode、verified_source、effective_at 和涉及的主体范围。需监护时按真实绑定核对 guardian、被监护人、家庭、证据、目的、当前状态、有效期、记录 ID 和版本，使用 lockGuardianConsentChainHead 锁前驱并验证未被替代。不能证明时拒绝。监护同意、成年人、CASE_READ、FAMILY_MANAGEMENT、017 守卫均不能推导 Safety 正文用途许可。另需明确覆盖本消息、主体、用途的 Consent 依据及 Compliance 适用决定和版本，含适用性、撤回及替代保护。未发现该正式依据，默认不可用。测试只在隔离库以测试侧关联记录模拟缺少的专用依据，仍执行真实会话、绑定、profile 和适用的现行同意检查。不得创设生产 featureCode、豁免或批准布尔值。

在两事务内均须 app.lock_own_message_for_use(family, case, message) 严格为 true，099 的 FOR SHARE NOWAIT 保持到事务结束。当前授权和来源成立后，优先查同一已完成命令，随后已 HOLD 返回 ALREADY_HELD。这两项不要求新规则或保存版本等于现版本，均不读正文。未完成、错源或异常回执不可成功。新评估要求 Case 非 CLOSED 且等于保存版本，禁止随当前版本重贴标签。

## SM-03 评估及结果

读正文前按上述作用域锁定当前适用的发布和审批记录，核对出处、范围、有效区间、未撤回、未替代及 policyRef、policyVersion、ruleRef、ruleVersion。必须保护当前指针及其更新和插入替代路径。仅锁旧版本行不足。只在 R 持锁且时间仍有效时单独 SELECT 该唯一消息的 content 一次，事务内本地确定性评估，无网络。输入为准确元数据、快照及锁定规则，结果附同源证明。正文不离开 R，异常转换为固定错误，禁用原文、派生自由文本进入日志、事件或响应。离开 R 只携带不可变引用、版本和已校验结构化结果。

肯定和否定都严格比对四元组与准确 DIALOGUE_MESSAGE 引用，拒绝缺失、异源、多余未验证引用及不受信类别。沿用 runSafetyPrecheck，仅肯定映射 ENTER_HOLD，否定映射绑定同次来源和版本的 ALLOW，不产生复用凭证。UNKNOWN、DECLINED、CONFLICT 在内部按原状态分别记录非敏感原因，均无决定。缺失、未发布、撤销、过期、不适用、无法保护或形状异常为 SAFETY_PRECHECK_INVALID，有效身份漂移为 SAFETY_PRECHECK_STALE。原访问错误与并发冲突保持失败语义。

## SM-04 使用及回滚

U 不复用 R 的锁。否定走独立短 RLS 事务重锁重查，肯定在现有 EnterSafetyHold 的同一 Drizzle 回调内执行，禁止另开连接代查。在新分支以必需的受信事务守卫绑定来源，槽重放也须先通过当前访问和来源检查。新写在 Case 锁后、transition 前重新核对 R 的完整依据、版本、当前状态和引用，避免仅比较传入身份。拒绝进入或放行任何过时结果。新命令复用原 request hash、Risk Event、Case Event、Audit 和幂等完成，禁止直接写或改解除。并发同键沿用原槽，失败整笔回滚。

所有时限以实际使用时钟（DB clock_timestamp，非事务起点）检查，等于截止即拒绝。锁等待后、读前、实际消费前及事务返回前核验最早截止，含 session、profile/Consent、用途及规则。行锁不能延长有效期。无法保证覆盖所需使用窗口的依据不得消费，不能用估计安全余量承诺提交。测试正向用稳定的事务内受保护依据，明确到期和提交保护不足的拒绝用例。写方先提交则重读拒绝，读方先保护则写方等待或冲突，释放后下一次重查。负向不持久化放行，不承诺后续动作权限。

## Verification

按 [任务](tasks.md) 先红后绿，保存逐例数据库差分和无敏感原文证据。真实 T002 仍需 [来源合同](../../phase5-d6-real-external-authority-content/contracts/safety-rule-intake.md) 的批准来源、适用决定、可保持至使用的撤销机制和普通输入正例，另行准入。技术验证不勾选 D6 T002。
