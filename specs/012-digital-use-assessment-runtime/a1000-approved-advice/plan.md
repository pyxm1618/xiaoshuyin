# 012 T1211 · A1000 正文计划

## Upstream Traceability

Phase 2，[冻结规格](spec.md) 1–5，沿 [FR-007](../spec.md)、[T1210 → T1211](../tasks.md) 及 011 明选分流。V1-D43 保留 A2001 → A1000 → MAIN，专业发布遵循总体技术 §6.1、19A.2/4 和 V1 技术 §7.5、12.2A、40。复用 [017](../../017-professional-knowledge-foundation/spec.md) T1704、PKU-01～04。

## Constitution Check

Mode A。生产只在 apps/server/api/src 下 app.ts、routes/digital-use-assessment.ts、services/digital-use-assessment.ts 接入可选的服务端 A1000 来源并保护原 GET。三处 EXACT 均授予 012。无新请求字段、环境变量、迁移或启动加载。保持 v1 空绑定、原命令、公开合同与 017 实现。无模型、外发、家庭写或自动发布。

## Design

1. 先用原 FAMILY_MANAGEMENT 读取核准本人、家庭、Case、目标、Scene、A1000 实际到达和可读性。未配置时直接保留原缺项。配置后先在专业消费用途下用 assertProfessionalKnowledgeConsumptionInTransaction 核权，拒绝不查来源。服务端按 DIGITAL_USE、包版本、A1000 和一般建议用途取得当前审核 Policy 唯一指定记录，含策略版、有效窗、适用的已批准发布包引用、versionId、revision 和完整 Scene ref。独立核该包版本绑定中四元组恰命中一次。策略选择和适用事实由获准来源提供，不能从发布行、请求或时长推导。
2. 调 withVerifiedProfessionalKnowledgeConsumption，loadCandidates 只提交同目标、同 Scene 单一 versionId。使用真实 RLS、服务端阶段、年龄段、语言、适用与排除事实、风险及独立批准和资格来源。017 在两次 RR 间查外部证明，末次事务核本地资格、发布证明和时窗。只取唯一获准的 getProfessionalKnowledgeVersion 快照，核身份、修订、语义版、包、用途、范围和来源。请求内保留对应 proof 用于最终守卫，绝不把 RR 结果单独当可交付凭证。
3. 约定该候选 content 只含 nodeCode=A1000、policyVersion 与 body，按 017 规范重算完整 contentHash、sourceSetHash 及语义绑定。sources 锁 V1 产品 Blob、标题、定位和原段 SHA-256，正文 UTF-8 含 LF 逐字比对 [分析](analysis.md) 摘要。正文只取受保护的 PG content.body。按规格 3 投影，contentVersion 用 semanticVersion，provenance 取已匹配的文档、文档版、Blob、标题及同一内容版。两态 private, no-store。
4. 最终用原家庭 RC 事务，先按既有顺序锁家庭、Case 和节点，重读原门禁及目标、Case 版、节点版和 Scene。策略、指定、适用事实、资格和批准必须能在本地受保护期间重新核定并保持到决定，沿用 017 的独立来源保护约束。以同一版本、修订和 proof 调 withInternalPublicationUse（FAMILY_MANAGEMENT），在回调内复核全部绑定、有效窗及实际输出，按数据库时钟收尾。只用同一客户端，不切用途、不联网、不追加阻塞锁。提交后才响应。独立来源不能保证有效使用时不发正文。
5. 有界查验。确定的资产缺失、歧义、未知适用性、错配、撤下、过期、专业查验超时或保护不可得，先回滚，再按当下原节点重读返回原 UNAVAILABLE。017 的共享 404 必须重核原节点及独立专业权限，仍无权沿拒绝。权限、Safety、Compliance、连接和其他系统错误保留原语义。无回退、缓存或重放旧正文。两态均沿原 RETURN_MAIN。

## Verification

按 [任务](tasks.md) 的隔离 PostgreSQL、普通应用角色和实际 HTTP 验证。只在隔离装配提供合成策略、Scene 指派、适用事实、资格及批准源，须支持失效与保护。真实策略、专业包、来源保障和发布接入另验。
