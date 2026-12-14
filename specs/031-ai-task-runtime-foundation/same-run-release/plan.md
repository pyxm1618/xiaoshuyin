# Phase 3 · 同一 Run 内部执行与释放

## Upstream Traceability

继承 [冻结规格](spec.md) 6b6a35b47812b24e513c8e19e9ff2120b99ed6e4、031 T3109–T3111、032 T3206–T3210、V1 技术设计 §§14A–18、27B、29–30、32、37.1、V1-C20–25/C27–28/C31–33/C41、V1-D02。基准 Main 6a586672fe79d6b734e07b38f35e8ca3bccdfe6b。沿用 PostgreSQL 18、现有 TypeScript 服务、SDK、pg-boss 以及 031/032 的实际来源与合规责任边界。

## Summary and Constitution Check

070 消息唯一，071 固定认领代次与 token。074 只允许一至两次尝试，PROCESSING 不接受已观测 RESPONSE。现有 execute.ts 入口主动 CLAIM，返回成功候选前 FINISH。release.ts 首次放行只接受实时 PROCESSING。候选校验成功必须能够作为当前认领内的阶段事实落库。单任务行为、旧回执和 032 当前性要求均保留。没有第二个 Run、外发队列或业务状态机。

## Project Structure

Mode B。登记前确认实际迁移序列唯一，建议唯一新增 EXACT 为 `db/migrations/103_ai_run_stage_evidence.sql`，归 `031-ai-task-runtime-foundation`。该文件名尚未登记。编号冲突需针对该项复审。PR 1 仅规划和归属，正式合入并生效后 PR 2 才可消费。

- 031 单写迁移、共享 `db/schema/index.ts` 的 aiRuns 部分、`apps/server/api/src/ai/task-runtime/` 下现有 run-store.ts、execute.ts、budget.ts。contracts.ts 与 candidate.ts 只在已有任务类型或候选检查无法表达阶段绑定时增量调整，禁止把旧校验放宽至接受多阶段输入。
- 032 独占 `apps/server/api/src/ai/decision-response-release/` 的 decision.ts、release.ts。先复用当前实现，只有受保护绑定、逐单元交接及历史资格确需增量时改动。032 不写入数据库，不对 031 终态二次授权。
- 按实际差量在一个 change-binding 内分别绑定原 feature。测试路径见任务，按实更新 G1 和精确迁移库存。未授予 030 路由、102 队列、生成合同、模型注册、真实内容或标识写入路径。已有写者缺实际接口时仅暂停依赖该接口的实现，先补原责任线准入。

## Design

### FR-001、FR-002 · 认领与阶段账实

在原 ai_runs 同行增加有界的可空组合执行证据。未标记行必须满足 074 原约束，禁止事后把既存单任务、历史 201 或终态转换为组合行。仅授权入队事务可初始化组合绑定。限制应用角色的列权限，沿用 FORCE RLS。固定搜索路径的窄写入函数撤销 PUBLIC，限定实际最小服务身份。旧 071/074 入口不得通过原 FINISH、CLAIM 或预留操作绕过组合校验。保留 097 仅聚合 EXPIRE 和 099 停用后必要结算。不得编辑历史迁移。

102 或已获准普通执行宿主先提交唯一认领。执行者从真实宿主取得该 Run 与现有 fence，复核消息、Case、主体、任务许可与版本。每次变更锁定同一 Run 后按数据库时钟检查代次、token、期限、上一个已持久化事实及调用序号。禁止重领、跨链借用、旧调用覆盖和终态续写。先依授权写者固定原有来源锁序，再锁运行行。与真实 099 停用争用时遵守原 NOWAIT 和整笔失败语义，任何可能已发送的操作不重试。不能跨网络调用持有数据库事务。

逐次保留不可变任务、上下文版本、来源引用、路由和模型、Prompt、授权、成本单位、预留、调用及返回观测摘要。按 §37.1 和适用路由更严上限，普通两次，高影响最多三次，独立复核仅在批准要求下执行。整链最多一次可证明未发送的瞬时重试，计入上限。若剩余次数、预算和期限不能覆盖全部必需步骤，不预留。单次返回量超预留或累计越界不得交付，未知计量保留未知。实际模型返回是阶段证据，保持 PROCESSING。继续以原有期限和预留语义处理进程中断，阶段间已观测结果不回退为未发送；到期后只能终结，102 单独核销原 job。

### FR-003、FR-004 · 输出与终结

两条链各自取得有效任务许可、028 资格、029 序列化上下文及适用来源版本。来源读取、预留、实际发前、返回分别核对。031 真实候选经 JSON Schema、Zod 后交 032 重新取证核准 Decision。需要独立复核时按批准政策的适用阶段执行。Response 必须独立调用、独立身份和输入授权。输出审核依完整生成内容，不能用先前 Decision 或决策审核替代。缺必需审核能力时阻断。

按 032 ReleaseBinding 逐一记录 §18.3 的 release_mode、case_version、context_revision、consent_version、policy_version、package_version、compliance_policy_version、age_band、minor_mode、ai_disclosure_required、generated_content_label_required、allowed_response_intents、allowed_audience。附真实内容、标签、来源和审核的精确引用与摘要。原文和凭据不得复写入阶段证据或日志。

仅允许原 032 裁决的完整低风险单元流式交接，高影响先完整缓冲。每次通过实际写者的撤权互锁在最后可见边界核对当前身份、当事人授权、主线、来源、Consent、Safety、Compliance、规则与受众、标识、摘要和当前认领。先持久化待交接的精确单元引用和序位，再用原受控出口观察实际交接；检查通过、可证交接、客户端收讫分开记录。失效时停止后续单元。最终交接已证、预算和资格仍有效才能按同一 fence 结算 SUCCESS 一次。失联、提交未知、观测不全不得补发或报成功。恢复只对可证交接的原内容重新核权，不能向首次释放函数注入伪造 PROCESSING。状态查询不含正文。

## Verification and Recovery

按 [任务](tasks.md) 执行。先核真实 097、099、102 的受保护 Main 前驱、签发身份及受限服务权限，再消费相应机制。终止新组合准入后按原到期和 job 核销路径处理存量，保留证据且不回写旧行。没有实际内容及标识写者、输出互锁或真实路由时不得交付该出口。T3110 和 T3210 公开激活、真实模型、真机、专业发布和正式生产授权另核。
