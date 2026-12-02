# Slice 29 — Context Builder Foundation

> Status: SPECIFY / CLARIFY CANDIDATE — NOT FROZEN
> V1 Phase 3: Professional Knowledge & AI
> Role: Plan AI 1 only. This document does not authorize planning, implementation, production enablement or merge.
> Date: 2026-12-01

## 1. Upstream Traceability

本 Slice 是四份正式 Authority 的下位需求合同，不是新的上位架构。任何不一致以正式 Authority 为准，不通过本 Spec 隐式修订产品或技术设计。

| Authority（Git blob） | 本 Slice 的规范依据 |
| --- | --- |
| `Docs/总产品需求.md` — `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` | 个性化但不取代人的决定、家庭信任、隐私与安全、AI 服务于解决真实问题 |
| `Docs/V1产品需求.md` — `139cbe39153fcc5303b46a9d0f2b77e37a547030` | V1-C02/C03/C20/C21/C22/C23/C24/C25/C27/C28/C32/C37/C39/C40/C41；V1-X01/X04/X05/X07/X13；§17–19；既有 U06/U08/U14/U15 场景 |
| `Docs/总体技术架构.md` — `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` | AI orchestration、数据与业务 Authority 分离，受用途约束的读取，不将 LLM 作为领域事实权威 |
| `Docs/V1技术设计.md` — `f84ed89710bf040500f520e5b6e82362c2cd5a26` | §9 Authorization/Consent，§11 purpose-bound derived data，§13–14 Knowledge/Memory，§14A–14A.5 Context Builder，§15–16 AI Task，§19–20 Model Route，§29.5–30 撤回/失效与并发，§37.1 有界运行，§38 Phase 3/5，§40 启用门禁 |

Authority inputs snapshot: `.specify/authority-inputs.json` blob `9b3766c615e793cc244b06c8486a26471ee4b807`。登记的 AUTH-V1T-089–094 对应 §14A–14A.5；AUTH-V1T-048/095/109/195 对应 §11/15/19/Phase 3。登记为 FUTURE_UNIMPLEMENTED 且无绑定，不单独证明无任何相关实现；须结合实际仓库与 owner contracts 判断。不得据此自行修改 registry。

本次从当时六项 CI 全部成功的 Main `0c0496cc3cab75a33c42a20e2747f77e03f157b9` 建立独立候选。起草过程中 Main 演进经 #286 到 `c0d5804d19cca9d70eb0dbf14e14fe5cb57354dc`（Integration Tests failure），再经 #270 到 `86f74d88446482d0c18482379a52e7b986af1078`（建分支时 Integration 尚在运行）。已核对这两个区间的变更范围：CI evidence read token、既有 R05 ER1 legacy resume 与其验证，不改变上述 Authority blobs，不占用本 Spec 路径。R05 的当前 Scene 状态必须由既有 Scene owner 读取，不由本 Slice 复制流程。正式冻结必须重新核验最新 Main、实际差异、CI 与治理，不能以起草基线代替最终基线。

## 2. 背景、选型与缺口

小树荫的 AI 不是一个任意读取整个家庭档案的聊天机器人。它必须在特定业务任务、当前家庭/Case、用途与权限之内获得完成任务真正需要的信息。当前事实、隐私、Safety 和 Policy 优先于历史记忆或模型推断；专业知识只能来自当前合法、适用且正式批准的来源。现有领域及检索基础设施分散存在，但 Main 尚未建立 §14A 所规定的独立 Context Builder。没有证据证明通用的合法模型上下文读取、Family Memory、实际生产 TaskModelRegistry resolve 或完整 Professional Retrieval Runtime 已可消费。不能以已有数据表、技术测试、规划候选替代真实 owner 合同。

| 选择维度 | A: Professional Retrieval Runtime | B: Context Builder Foundation | C: AI Task Runtime Foundation |
| --- | --- | --- | --- |
| Authority / V1 | §13、§38 Phase 3；必要 | §14A、§38 Phase 3；必要 | §15–16、§38 Phase 3；必要 |
| 独立职责 | 执行获批专业检索路线并保障消费合法 | 受用途约束的上下文选择、裁剪、来源追踪 | 执行 AI Task、调用及结果血缘、失败处理和复核 |
| 设计条件 | 可描述总体约束；实际获批路线及 owner runtime 合同仍待完成 | §14A 已明确顺序、优先级、预算及 provenance，可独立冻结语义 | 可描述上位边界；需要先稳定 Context 与 Model Route 的消费语义 |
| 关键依赖 | 018 真实 Gold Release、025–027 完整技术/评估证据及正式选路、016/017 专业发布和真实数据处理许可 | 当前领域/授权/Safety owner、028 route budget、合法消息/Memory/RAG 读取及 task policy；可独立设计，不可虚构可用性 | Context Builder、TaskModelRegistry、AI 调用与输出验证、实际状态及业务提交 owner |
| 避免重复和占位 | 不能重复 024–026 或提前选 A/B/C | 不建设来源 owner、检索路线、TaskModelRegistry 或 AI 执行器；缺失依赖 fail closed | 过早构建会迫使临时上下文/路由或重复状态机 |
| 对 V1 的价值 | 真实专业质量是必要的；当前阻塞更多依赖正式评估 | 先解决每次 AI 到底看哪些数据、为什么能看、如何限制和回溯；建立后续共同输入边界 | 在输入和路由可用后最有效 |

**选择 B — Context Builder Foundation。** 这不是预先决定模型或检索胜者，也不减少 V1 对专业知识、Memory 或 AI 执行的要求。A 与 C 后续由各自合法工作线建设，本 Slice 不指定其编号。拒绝把三个方向合并。选型不依赖实际生产路线已经批准；设计完成不能等同于 Runtime 或真实家庭服务可用。

## 3. Scope

### In Scope

- 以具体 AI Task 的 purpose、当前 actor/family/case、授权、Consent、Safety、Case/Scene/Domain Policy 及适用版本为约束的 Context Builder 语义；只消费现有 owner 所提供的真实信息。
- 当前业务结构化事实、合法 Family Memory、必要近期对话、适用 Professional RAG 的来源边界、选择规则和明确缺失状态。
- 消费获批 Model Route 的真实预算，按 §14A.4 控制上下文长度；不能为了缩小上下文而削弱业务和安全约束。
- 生成供 AI Task Runtime 后续消费的有界上下文以及 §14A.5 要求的来源和版本记录，保证后续能够检测 stale/revoked context；不在本 Slice 创建第二套 ai_run ledger。
- 正常、拒绝、缺失、不可用、过大、冲突、失效和并发变化的可验证语义。
- 独立的确定性规则可在后续合法开发门禁满足后用真实 owner 合同的测试证据验证；合成测试不得成为生产权限、发布、模型路线或服务可用性的证明。

### Out of Scope

- AI Task Runtime、模型/工具调用、模型响应解析/执行/发布、ai_run 持久化、重试执行器、业务写入或业务状态机。
- TaskModelRegistry、模型选择、成本路线或 fallback 决策；通用 Model Gateway、Agent Framework。
- A/B/C 检索实现、专业评估/Gold Dataset、真实专业发布、专业批准与 reviewer 资格、检索路线选择或生产启用。
- Family Memory 写入/派生/索引/删除实现，通用消息读取 API，另建全量家庭数据或临时生产 reader；不迁移现有 Case/Evidence/Scene 的 owner 权限。
- 另建 Authorization、Consent、Compliance、Safety、Policy、工具权限、数据处理合法性或身份系统；不新增或扩大 consent purpose、cross-member source use、minor CASE/AI processing 权限。
- 不为未确认的长期产品需求引入抽象，不新增面向用户的 API、页面、数据库表、配置平台或迁移作为本 Spec 的必要条件；任何后来出现的确实必要的 owner 合同变更必须在正式治理下单独处理，不能借 029 自授权。
- 本阶段仅 spec.md；不包含 Plan、Checklist、Tasks、Analyze/Audit 1、生产代码、测试、Migration、CI、validator 或 registry 修改。

## 4. Business Scenarios

US-01 — 当前问题理解（P1，V1-C02/C03/C20/C22/C24，既有 U06/U08）：家长或其他获准 actor 在当前 Case 进行明确任务。AI 应基于经授权的当前事实和当前 Scene/Policy，而不是以过时对话或历史派生总结覆盖最新陈述、冲突、UNKNOWN 或事实修正。Context Builder 不决定业务结论。

US-02 — 有边界的个性化建议（P1，V1-C20/C21/C25/C37/C39/C41，既有 U14/U15）：任务确实需要长期记忆、近期对话或专业知识时，只能使用为该 actor/family/case/purpose/task 合法且当前有效的来源。家长、家庭成员、监护人、受邀参与者身份均非读取另一成员全部私密信息的授权。无有效权限或必需来源时不得用别的人的数据、模型推断或技术 fixture 顶替。

US-03 — 安全且可追溯的持续服务（P1，V1-C22/C23/C25/C27/C28/C32）：任务在数据修正、撤回授权、Case/Scene/Policy/Safety/route 变化后不得继续消费旧上下文；真实失败必须显式呈现给后续合法调用者。历史审计记录与当前有效性分离。必要的风险和权限约束不得因 token 不足消失。

## 5. Logical Input, Output and Authority Boundaries

以下为需求语义，不是提前设计 API/DTO/数据库结构。

### Input

由现有 task/application owner 确立的 task identity/role、真实 actor 及 family/case 目标、明确 purpose、当前 task 所要求的数据范围与已批准的 system/response policy、可调用 tools、prompt version；由各 authoritative owner 验证的当前身份/业务状态、来源、授权、Consent、Safety、Domain Policy、Scene Package 与版本；由 028/其正式生产准入链提供的实际适用 Model Route 和预算。输入中的客户端声称、裸 ID、字符串角色、自称 allow、caller-supplied budget 不构成 Authority。Builder 不执行模型，也不因调用者要求而取得额外权限。

### Output

成功仅表示在已核验 scope 与当前版本内构造完成的、足以完成具体任务的上下文及所选数据的 provenance/预算边界；它不是 dispatch permission、生产批准、AI 结论或业务提交。应能区分 authorized-empty、合法不适用/非必需、被拒绝、依赖不可用、陈旧及 CONTEXT_TOO_LARGE 等语义；除 §14A 明示的错误语义外，本 Spec 不冻结新的全局错误码体系。非成功不得附带可被误用为完整成功上下文的私密 payload。

### Owner Boundaries

| 信息/决定 | 唯一业务 Authority / ownership | Context Builder 边界 |
| --- | --- | --- |
| Actor、Family、Case、Purpose、访问权限、Consent、Compliance | 现有身份/参与、授权与 consent/compliance owners | 只消费当前真实决定；不得用 actor 自述或通用角色替代细粒度访问 |
| Safety、Case/phase/Scene、Domain Policy | Safety/Case/Scene owners | 消费实际当前结果，不重新执行专业规则、不擅自清 HOLD 或推进 Scene |
| 事实与来源 | Case/Evidence/各 domain owners | 选择任务所需的合法当前事实，不重写或修复源数据 |
| Family Memory | §14 与 Phase 5 的 Memory owner | 仅取当前 Purpose 允许且 source links 有效的派生记忆；不是家庭事实主库 |
| 近期对话 | 合法会话/消息与来源 owner | 只取必要且已授权片段；不创建全量消息服务 |
| 专业知识 | 016/017 发布/消费 authority、018–027 及后续真实批准的 retrieval owner | 消费合法、适用、当前发布的检索结果；不决定路线或批准专业内容 |
| Model Route | 028 及正式生产资格 owner | 只消费已准入 route、能力、预算、版本；无有效结果则不构造可执行上下文 |
| Allowed tools、system/response policy、prompt version | 现有/经正式批准的 task/policy/tool owners | 只使用适用版本与允许范围；不扩权或创造通用工具框架 |
| ai_run、调用、结果及应用 | AI Task Runtime（§15–16/30）和领域提交 owner | 交付上下文和来源/版本信息；不调用模型、不持久化 ai_run、不提交业务结果 |

## 6. Functional Requirements

**FR-001 — Purpose-bound identity and task scope.** [V1-C20/C21; §9/14A] 每次构造必须绑定真实已认证的 actor、明确 family/case、合法 task purpose 与任务上下文。只能读取完成该任务必要且获准的范围。身份失效、Case 不属于目标 family、无权参与或用途无依据时拒绝；不得信任客户端声称或依据裸 ID 推断权限。

**FR-002 — Mandatory order and gates.** [§14A/14A.1; V1-C20/C21/C25/C39/C41] 保持 Authority 所列的逻辑次序：1 actor/family/case/purpose；2 Authorization/Consent；3 Safety state；4 当前 Case/phase/Scene Node；5 Domain Policy/Scene Package；6 当前结构化事实；7 purpose-allowed Family Memory；8 必要近期对话；9 applicable Professional RAG；10 allowed tools；11 system/response policy。先建立必要的身份及授权判定所需最小事实，不在授权前读取业务内容或私密来源，不允许先取全量家庭对象再依赖 Prompt 过滤。适用 Compliance、数据处理和外发限制同样前置；RLS 与应用层真实 owner authorization 各自不能省略。Safety/Policy 不可用或不能确认任务被允许时，不得按普通安全任务放行；安全专用任务仅依正式获准合同。

**FR-003 — Source priority and integrity.** [§14A.2; V1-C02/C03/C22/C24/C32; V1-X05] 保留 Authority 的优先级：current PostgreSQL Domain Facts/current versions > current Policy/Consent/Safety > current structured evidence > derived Family Memory > recent conversation。此优先级不是让事实覆盖安全/授权门禁；后者始终不可绕过。保留 Statement、Observation、Fact、Hypothesis 及实际来源，显式承载 UNKNOWN/CONFLICT/未确认；不得将用户主张、角色扮演、摘要或模型推断冒充已确认事实，不擅自解决冲突。

**FR-004 — Current structured facts.** [§14A; V1-C02/C20/C22/C32] 从合法 domain owner 消费任务必要的当前事实及相应版本、状态和 provenance；不能用缓存或历史表象替代已知新事实，不从原始私密 payload 自行推导共享事实。缺少必需事实时依现有任务合同表达未知/无法完成，而非制造事实或默认成功。

**FR-005 — Family Memory.** [§11/14/14A.2; V1-C21/C22/C23/C32; V1-X07/X13] 只消费适用 purpose、权限、当前有效性及 source links 经 owner 确认的派生 Memory。不得消费因 source correction/deletion/consent withdrawal 已失效的记忆；不得用摘要消除原来源限制。未建立真实 owner 时不制造 reader 或假 Memory；仅当任务合法且不需要该来源时允许明确不消费，否则拒绝或返回真实依赖不可用。

**FR-006 — Recent conversation.** [§14A.1/14A.3; V1-C20/C21/C39/C41] 仅取完成该任务必要、当前允许且来源可追溯的近期窗口，不能先读取全部历史再裁剪或汇总。禁止跨 actor/family/case/purpose 漏读，不将参与邀请、回复、监护身份、匿名化、redaction 或摘要视为源内容/模型处理授权。当前既有 message write / receipt 路径不自动具备合法模型读取权限。必须尊重来源、用途、可见性与版本；私密信息不得泄露至 prompt、模型、日志、provenance 或非获准接收者。

**FR-007 — Professional RAG.** [§13/14A; V1-C25/C37/C41; V1-X01] 只消费真实合法 owner 返回的当前已批准、发布、适用于任务/年龄/场景/风险的专业内容，保留 knowledge IDs/version/source 与当前消费资格。不得自行选择 A/B/C，不能把 Slice 24 技术路线、候选测试、Gold fixture 或 AI 评估当正式生产批准。检索查询中的真实家庭信息也受用途和处理/外发门禁约束；禁止先外发再过滤。依赖失效或不可用按 FR-011 处理。

**FR-008 — Model Route and budgets.** [§14A.4/19/20/37.1; V1-C27/C41] 只消费当前合法、与 task role/capability 和版本匹配的 Model Route（含实际准入状态）。使用其 `max_context_tokens`、`reserved_output_tokens`、`memory_budget`、`rag_budget`、`recent_conversation_budget`，同时服从适用 §37.1 的输入上限；input 不得超过 max_context_tokens 减 reserved_output_tokens 或更严格已批准上限。各来源分预算及总预算均必须满足；必要 system/response policy、prompt、tool definitions 和输入格式开销须计入实际输入。缺失、不合法、不可验证或不适用的 route/token accounting 不能默认放行。不得 invent 数值、选模型、批准 fallback 或使用试验路线；获准 route 变化/更紧预算时原上下文须重新核验/构造。

**FR-009 — Trimming and protected information.** [§14A.4; V1-C02/C03/C20/C25/C27] 依 Authority 先移除低相关/重复近期对话，再裁剪低相关派生 Memory，最后裁剪 RAG chunks。仍须符合各分预算和总上限；不得通过截断改写原义、移除来源/适用性约束或隐藏 CONFLICT/UNKNOWN。Case、phase/Scene Node、Policy、Safety、Consent、必要业务事实及其它任务必需的权限和安全约束不可作为普通可裁剪信息。如果不能在保留必需内容下满足预算，返回 CONTEXT_TOO_LARGE 或由已批准任务合同决定缩小任务，不生成表面合格的成功上下文。不能为了裁剪而把必需专业依据或其他任务必要来源改成可选。

**FR-010 — Provenance.** [§14A.5/15/30; V1-C22/C23/C28/C32] 提供后续 ai_run owner 可消费的真实记录：`case_version`、`context_revision`、`scene_node_code`、`purpose`、`consent_version`、`policy_version`、`scene_package_version`、`memory_ids[]`、`knowledge_ids[]`、`recent_message_ids[]`、`allowed_tools[]`、`model_route_version`、`prompt_version`。来源标识与版本须对应最终实际消费内容（裁剪后），必要的当前源资格和实际 task/actor scope 可核验，区分真正空结果与不可用/未授权。不编造 revision 或不可用来源版本，不以日志保留完整私密内容。source IDs/metadata 仍按权限处理，不能泄露拒绝来源或其他成员身份。Context Builder 交付 provenance，不创设 ai_runs 持久化、第二套审计台账或新的数据保留政策。

**FR-011 — Required versus optional, fail closed.** [§14A/15/40; V1-C03/C24/C25/C27/C37] 任务所需来源与允许省略的范围由已有且正式适用的 task/Domain/Scene Policy 决定，非 caller 随意标记、非 Builder 为解锁预算作决定。真实合法空集与缺失、被拒、不可用、异常不同。任一必需来源、合法权限、安全/Policy、route、prompt/tools 限制无法确认时，不返回可执行成功上下文；只对经 Authority 允许省略的来源，明确不消费并保留真实状态。不得 fallback 到不合法来源、伪造空值、生产 fixture、占位 API 或隐式扩大用途。

**FR-012 — Freshness and revocation.** [§29.5–30/14A.5; V1-C22/C25/C27/C28/C32; V1-X13] 选择、构造及输出边界必须基于可追溯的当前状态，构造中发现关键依赖变化/失效，拒绝或重新在合法 scope 下构造。向 AI Task Runtime 交付足以在模型调用前及结果应用前按 §15/30 重新检查的实际版本与依赖信息；过期上下文不可当当前成功。撤回、删除、更正、Safety HOLD、版本变化、route change 不得因历史缓存、并发或重试而绕过。不能声称已经发往外部的内容被自动召回；后续调用、结果与业务提交由其 owner 控制。

**FR-013 — Bounded side effects and privacy.** [§14A/15/16/40; V1-C24/C25/C27/C41] Context Builder 不产生业务状态改变、模型/工具调用、专业发布、权限授予或外部效果；错误信息、日志、审计与回传均不得泄露未获准数据。重复相同任务构造不会产生重复业务提交，也不能用历史成功绕过当前门禁。实际检索的任何外部动作由真实获准的 retrieval owner 管控，不属于 Builder 自行 dispatch 的能力。仅后续运行时可在其单独门禁内执行。

## 7. Acceptance Scenarios

各场景是未来的验收合同，不代表当前测试已运行或生产可用。正例必须基于实际适用的 owner 合同；合成数据仅用于明确隔离的技术验证，不用作真实专业/法律/生产批准。

| ID / FR | Given / When / Then |
| --- | --- |
| AS-01 / 001–002 | actor、当前 family/case、purpose 与合法任务齐备，必要 owner 决定有效；构造时先完成门禁再读取必要数据，输出绑定本任务范围，不多取其他成员数据。 |
| AS-02 / 001–002,006,013 | 错 family/case、失效身份、未获授权参与、未授权 purpose、私密来源或不满足未成年人处理条件；拒绝且对被禁止来源零 payload 读取/泄露，含日志及错误路径。不得把普通 CASE 权限当 AI 处理许可。 |
| AS-03 / 002,011 | Safety HOLD 或真实 Safety owner 不可用，普通任务不能获准；不得自行判断低风险。获准安全专用任务仅按其专门合同执行。 |
| AS-04 / 003–004 | 当前事实已修正或仍冲突/UNKNOWN，与旧 Memory/近期对话不一致；输出保留当前有效版本和未知/冲突，旧信息不覆盖、不生成新事实。 |
| AS-05 / 005,012 | Memory 记录源已撤回、更正或删除，或无法证明当前有效；不得消费，且合法必要性决定是否拒绝整个任务。 |
| AS-06 / 006 | 近期对话存在另一个成员私密回复、超范围历史；只取获准必要窗口；不能先读取后 redact，邀请/家庭身份不能作为共享依据。 |
| AS-07 / 007,011 | RAG 尚未选定获批路线、专业内容 draft/superseded/不适用或查询外发权限未获批准；不消费、不自行调用替代路线；必需来源不可用则非成功。 |
| AS-08 / 007,010 | 实际获批专业来源及适用路线返回可合法消费的结果；仅消费当前适用结果，provenance 与实际知识版本相符，不将技术 fixture 当批准。 |
| AS-09 / 008–009 | 获准 route 提供有效 token 上限和预留输出/来源预算，输入过长；按既定顺序裁剪，计入必要 policy/tools/prompt 开销，实际输出满足各上限。 |
| AS-10 / 009,011 | 必要 Case/Scene/Policy/Safety/Consent/事实及任务必需来源已占超预算；返回 CONTEXT_TOO_LARGE 或合法缩小任务路径，不删除保护约束来成功。 |
| AS-11 / 008,012 | route 不存在、未准入、预算缺失/不可核验、版本变化或更紧预算；不返回可执行成功，不默认模型/预算；后续获准变化需重建。 |
| AS-12 / 010 | 部分来源裁剪后构造成功；§14A.5 所列字段和最终实际消费内容一致，数组仅含真实消费来源，记录不泄露拒绝来源；后续能按权限核验必要版本和来源。 |
| AS-13 / 011 | 某来源合法空、合法不适用、不可用、拒绝各自发生；输出区分真实状态。必需来源缺失不可成功；合法可省略来源可不消费，不伪造该来源。 |
| AS-14 / 012 | 组装过程中或交付之后发生 Consent revoke、Safety/Case/Scene/Policy/route 变化或 source 失效；不允许旧上下文成为当前执行依据，交付信息支持后续运行时重新验证。 |
| AS-15 / 013 | 相同任务重试/并发、依赖失败或构造完成；不产生业务提交、模型/工具调用、额外权威或隐私泄露；每次仍受当前 scope 和版本约束。 |
| AS-16 / 001–013 | 只有测试 fixture 或尚未合并/启用的 owner 候选；技术验证不得使真实家庭上下文获得生产成功，不出现临时生产接口、伪授权、伪数据、默认路由。 |

## 8. Acceptance Evidence and Success Criteria

SC-01: 所有 scope/authorization/consent/safety/processing 拒绝场景无被禁止的数据 payload 读取或披露，包含拒绝和异常路径；正常路径只使用合法任务范围。对应 AS-01–03/06/07/15/16。
SC-02: 冲突/UNKNOWN、当前事实、修正、失效、来源优先级严格符合 Authority；合法空与不可用可区分；无伪造事实或占位成功。对应 AS-04–08/13–14/16。
SC-03: 成功上下文满足已核验 route 分预算、总预算与预留输出约束；超预算保护项不被删除，不能满足即明确非成功。对应 AS-09–11。
SC-04: 成功输出完整提供 §14A.5 的真实 provenance，来源与最终实际消费一致，权限不扩大、版本变化可检测，后续 ai_run owner 能消费。对应 AS-12/14。
SC-05: Builder 无独立业务写入、模型调用、路线批准或重复业务结果，不重复建设已有 owner，缺失依赖不制造生产成功。对应 AS-15–16。

后续合法开发的验收证据至少应包括：真实授权/Consent/Safety/Policy 拒绝与读取边界的反例；当前事实与来源修正、撤回及陈旧性反例；按实际预算逐项核验的正反例；最终来源/版本记录与消费内容的一致性；真实 owner 接入时的 scope 与有效性复核。只读分析与合成单元证据只能证明相应的机制，不证明真实生产依赖已准入。不得通过简化场景或改弱断言宣告通过。本 Spec 不指定测试文件、开发顺序、API 或实现技术。

## 9. Dependencies and Stage Gates

下表为本轮观察快照，不把开放 PR、历史绿 CI 或技术测试当已合并的正式当前 Runtime。F=Spec Freeze，P=Planning Freeze/Audit 1，I=Implement（另有真实使用/生产启用门禁）。F 的“非阻塞”限于上位需求语义明确、未确认上游不被假定为可用且本 Spec 的该范围正确；若发生真实 Authority 冲突，F/P 均须停止解决。P 只能冻结不依赖猜测的合同与范围，不批准未知 owner 接口。I 的独立确定性机制与真实生产接入须分别有真实合法准入；本 Spec 不提前划分 Tasks 或授予任一开发组权限。

| Dependency / Authority | Observed repository reality | F | P | I / release evidence |
| --- | --- | --- | --- | --- |
| 001/003/004/010 等身份、参与、Evidence、Authorization/Consent/Compliance；§9/11/14A.1 | 现有 scoped authorization、compliance 检查及既有域能力。应用 Purpose 类型与 Consent purpose vocabulary 不同；现有 Consent 仅 UNDER_14_GUARDIAN_CONSENT / DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT；前者 v1 onboarding 不是一般 CASE/AI permission。#267、#283 为未完成的 source-use/authority 收敛工作；#247 等仍并行。 | 现有禁止/拒绝语义明确，不以未获准扩权为 F 前提 | 若真实接入需要未确定的目的/数据合同，该部分阻塞 | 必须有正式 Authority/Legal/Compliance、真实 owner 授权及可验证合法读取；不得绕过原权限。未批准的 shared formulation/plan proposal 不授予 AI 模型处理权限 |
| 009 Safety / D6，§14A/40 | #291 已合并说明 real Safety input intake，生产 evaluator 缺失真实专业规则/证据时默认 unavailable；#268 intake 未证明实际批准。 | 不阻塞明确的 fail-closed 需求 | 不冻结未知获准规则或接口 | 真实规则资产、专业 approval/current scope、证据和 owner composition 未经证实前不得完成普通生产上下文 |
| Case/Evidence/Scene/Policy，§14A/29.5–30 | 当前领域能力存在；#270 已合并修正既有 Scene resume；#280/#247/#277 等继续。不能推定已有完整 task-scoped facts reader。 | 非阻塞 | 任何所需读取/版本合同不明处阻塞对应真实接入规划 | 验证实际 owner、source authority、读取授权、版本与失效；由既有 owner 收敛，不在 029 复制 |
| Recent Conversation，§14A.3 | 现有消息写入及 committed receipt 等不证明已存在合法 AI recent-window reader；跨成员/未成年人/私密用途限制独立。 | 非阻塞，明确拒绝/非必需语义 | 未有真实合法 reader 的接入部分不得规划为已可用 | owner 合同和真实 processing permission；未批准不得读取或外发 |
| Family Memory，§11/14/14A，Phase 5 | Main 未证实存在可消费的完整 Memory runtime/source-link/current validity；历史对话或摘要不是替代。 | 非阻塞 | 所需真实 source-link/reader 合同未定则阻塞接入规划 | 正式 Memory owner 与 current validity/consent/revocation 合同及证据；无合法任务必要性不消费 |
| 016/017 Professional Knowledge，§13 | #57、#58、#273、#271 已合并（#271 `1f02db0b47403309224b4389453bafd08c83a457`）。#271 修正 consumption authority；真实 PUBLISHED 内容与专业审核资格必须另行证明；#292/#268 不构成真实批准。 | 非阻塞 | 无须假定真实内容；消费规划依 actual contract | 当前 publication/approval/eligibility/rights 与实际消费合同；拒绝未获批准的内容 |
| 018 Gold Dataset，§13/40 | 历史冻结 planning branch `plan/018-professional-retrieval-gold-dataset-authority-reconciliation` head `575495386d52f58a690155f103107ae0afa9bd6d`；未观察到真实 Gold RELEASED/professional reviewer 证明或该规划进入 Main。 | 非阻塞 | 不得据此冻结实际获批路线 | 真实正式 Gold 发布及后续实际 Eval，不能用 fixture 或 AI 自评替代 |
| 019–023，§13 | Main 已有 retrieval/provider/readiness 基础及相关规划；020 #153、021 #168、022 #149、023 #172 已合并。技术可用性不等于生产批准。 | 非阻塞 | 不重复基础设施，接入仅按真实公开合同 | 实际适用 runtime、pin、评估和数据处理批准 |
| 024–027，§13/40 | 024 原 #250 closed/unmerged；实际 #274 已合并 Candidate C 技术基础、#287 已合并 same-round B seam。025 #213/#295 仍开放；026 #279/#282 已合并 planning/admission，#263 仍开放；027 #272 仍开放，未证明正式完整 A/B/C Eval 或获批路线。 | 非阻塞 | 不冻结任何胜者或未确认 production retrieval interface | 真实相应候选、完整 Eval/Gold/route approval/pin 和消费 owner 合同；没有获批路线不得绕过 |
| 028 TaskModelRegistry，§19/20/14A.4 | #285 exact head `681ba238e93489d756bf6660a0759704f3635016` 的 Spec/Plan/Checklist/Tasks 已读取（Spec blob `3ee4bf07e6039bc0cd81de1eab03204665860340`）。formal Planning Freeze 尚受 CI 门禁；#296 ownership admission 仍开放。现有 Plan 的 public production resolution 明确仍为非成功，直到另行获准的真实 eligibility composition。 | 逻辑预算/角色/version/provenance 合同明确；非阻塞 | 复核 028 正式冻结且兼容的合同；不猜接口、不假定真实路由可用 | 实际合法 owner 接口、所需 implementation/ownership/eligibility approval；即使 028 合并也不自动满足真实生产使用 |
| Task Policy/Prompt/Tool/Runtime，§14A.5/15–16/18/22/30 | 实际 task-specific required/optional policy、prompt version、allowed-tools 来源及下游 ai_run owner 接入不能凭现有草案推定。 | 明确责任/拒绝语义，非阻塞 | 真实任务接入所需 contract 缺失则对应部分阻塞；不得建设第二套 workflow | 必须消费真实适用任务/Policy/prompt/tools 和版本；运行时在 dispatch/result 阶段复核；029 不实现后者 |
| Repo governance | Ruleset 27341100；Stage 1 spec-only 合法；ownership registry blob `5391316358514d9752dca959e0fd2b5464d19097` 未发现 029 实现准入。Main/CI 仍变动。 | exact-head 合格 Main、六项 CI、无冲突/范围与 governance、完整 Authority 审阅及正式冻结记录 | 仅 F 合格后 Plan AI 2，完成真实 planning/audit 1 并核对所需上游合同 | 单独 Owner 授权、实际 ownership admission、合格 Main/CI 与独立依赖证据；不因 F/P 通过自动放行 |

### Gate separation

1. Start Specify/Clarify: Owner 已允许，§14A 语义可独立分析；未交付 017/018/025–028 的真实生产能力不否决本阶段工作。
2. Spec Freeze: 只冻结需求/职责/依赖/验收语义；须完成本阶段全部 Authority 审阅和正式 exact-head CI/governance/基线核验。当前是候选，不声称通过。
3. Planning Freeze/Audit 1: 后续 Plan AI 2 只在 F 后启动，完整核对真实可用的 owner 合同、不可用依赖的非占位边界、ownership 及适用治理；不为未知真实接入冻结假接口。若范围无法在真实合同下独立验收，阻塞该部分，不将未完成项标为完成。
4. Implement: 不因设计/规划可并行而授予。仅在正式规划冻结、Owner 明确授权、实际实现路径的独立准入、依赖及合格基线核验后进入相应开发范围。允许独立确定性机制的条件须由后续 Plan/Audit 1 证实，不能以 production fixture/public fake source/route 获得正例。真实接入和生产启用还需真实来源、授权、专业/法律批准、实际 route 及适用 release evidence；严禁以技术验收冒充真实服务可用。
5. 无真实 Authority 允许时保持不可用，不引入替代工作流或临时生产接口。

## 10. Clarifications and Owner Decisions

- 当前 Scope 的选型、source priority、授权先于内容读取、protected trimming、版本与 provenance、失败语义由现有 §14A 等确定，无须 Owner 再挑选 A/B/C 或临时模型。
- FR-011 澄清：来源不是由 Builder 自己决定是否必须。只有适用 task/policy 允许时可省略；这避免把缺失依赖伪装为可用的业务结果。不得把任何一个明确的 V1 必需长期能力宣布为可永久省略。
- §14A.5 的 ai_run provenance 由 Builder 形成实际输入血缘，§15–16/30 的 ai_run 持久化、调用前与结果应用前复核由 Runtime/领域 owner 负责；两个 owner 不各自建立事实台账。
- 当前不需要 Owner 为未获批准的真实数据用途作临时豁免。若 #267 等上位 Authority/Legal/Compliance 的正式决定改变现有合法权限，或后续真实 task/source owner 不能提供所需权威合同，应单独向对应责任方报告；本 Spec 不批准这些变更。
- 不将生产模型、Gold、专业内容、Family Memory、真实 Safety rule 或 cross-member processing 的尚未批准状态改写为 V1 不需要这些能力。
- 当前候选须完成剩余正式审阅、Main 同步及治理门禁后，才可正式交接 Plan AI 2。

## 11. Stage Status

Selection: Context Builder Foundation (B).
Spec: candidate only, not frozen. No Plan / Checklist / Tasks or Audit 1 in this change.
Implementation authorization: NOT GRANTED.
