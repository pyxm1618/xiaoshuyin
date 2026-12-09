# Implementation Plan — Slice 35 Referral Foundation

状态：计划 AI 2 正式收口候选，Audit 1 与 Planning Freeze 以原 PR 的正式签发为准。V1 Phase 5；唯一规划 PR #386；Mode B。冻结 Spec `89218b3f4fe29f83db3895e6b77133828ab20583`。继承 Specify / Clarify 与 Spec Freeze，原 Head `8fadd0813ac0824ecec4c309b4c8f4ddb598b1bd`，原 Base `7f283ee8c6c98dccb3f0e89d6b79e2a12f648b43`。本候选基于已核实合格 Main `4b1b0bcf12af99b2b36dcf9254e79553e3df508f`，tree `5ee756b49b94898170dfbfcf2ef0246752d74f2a`；完整 CI 48237714212（含两个 G1 分片及 Integration Tests）及 Spec Governance 48237714477 均 SUCCESS（attempt 1）。

## Upstream Traceability

- Docs/总产品需求.md `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` §§2,8.6,22,27,31A。
- Docs/V1产品需求.md `139cbe39153fcc5303b46a9d0f2b77e37a547030` §§1.1,2.12,17–24,26,28；U19，V1-C11/C13/C21/C24/C25/C26/C28/C34/C35/C39/C41，V1-X08。
- Docs/总体技术架构.md `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` §§3,5,13–14。
- Docs/V1技术设计.md `669230cca52262ed88f9442dadd8ef8f6539077d` §§5,6.4–6.6,6.8,7.1,7.7,8.5–8.6,9–11,23,27,28.3,28.10–28.11,29.5–29.6,32,38–40。
- `.specify/authority-inputs.json` `808b1b9c7402aaef2fc5c8874096fe317be72199` 一致；AGENTS.md `59eded2a82db4d046b329f7d07044b24dbc40510`；`.specify/README.md` `0e18b942763b5cb44d124b3e0618de1b97cbb2c5`。继承 #386 Spec Freeze，不重新 Specify/Clarify。

## Summary

Referral 单独持久化，资源仅有精确身份、来源与适用性；以真实用户决策及经核实的 Staff 记录推进状态。依赖真实外部输入的生产能力默认不可用，但隔离真库使用非个人测试资源、可验证事件与批准依据，经真实认证和 C3 grant/assignment 形成合法正例。软件组 I 完成共享基础、资源及用户决策；组 II 在其基础上完成 Staff 实际证据转换、完整并发回滚及消费者事实合同。外部准入和真实运营不是新的代码组，不影响具备合法隔离测试依据的机制开发。两个组均归未来同一 Mode B 实施 PR 的有序交付，不拆行政 PR；正式实现前仍需 Owner 逐组授权。不得在不具备条件时释放实际运营能力。

## Technical Baseline

沿用仓库 Bun、Node、TypeScript、Fastify、Zod、Drizzle、PostgreSQL 18、Vitest、现有 pg 事务、OpenAPI 与 G1。无新增依赖、模型、工作队列、服务、环境开关或网络外呼。Migration 079 为候选（Main 已有 077，#370 使用 076，#387 使用 078）；最终准入时检查 Main、所有开放 PR 和 registry，确认无冲突后才可冻结具体编号。

## Constitution Check

- Authority、Spec、既有状态和 API 不变；只补 035 已有上游要求。
- 复用现有单一 authorize、Account/Person、Family、C3 assignment、Consent/Compliance/Safety 与证据 owner；没有第二授权或审批源。
- 新表限 referrals/support_resources；历史、审计、幂等沿用既有机制；实际事实与历史/当前资格分离。
- API 仅七条；用户接受/拒绝不替代任何法律许可；不新增 Staff capability 或 Consent purpose。
- 必须真库、真实认证、正反例、当前权限、事务及双向竞争；缺失外部事实只阻断相关生产路径。
- 正式基线、ownership 和候选 CI 尚未完成；不得宣称本候选已经通过 Constitution 正式门禁。

## Design

### 1. Existing contracts and owner boundaries

实际 Main 中 `packages/authorization/src/authorize.ts` 与 `apps/server/api/src/authz.ts` 使用单一授权；普通 Case 管理要求 FAMILY_MANAGEMENT、有效身份、目标 Family 成员及真正管理主体（现有 `families.created_by_person_id` 事实）。CASE_READ 不是 mutation authority，Guardian、participation 或其他家庭管理者不因此授权。`db/migrations/021_safety_resolver_staff_authority.sql`、029_staff_assignment_control_plane.sql 与 staff-authority commands 提供已存在的 GLOBAL/CASE exact assignment、parent grant、身份、有效期、grant/revoke、账户级序列化；SAFETY_RESOLVE 专用的 `app.set_staff_case_context`、`app.staff_case_authorized` 与 `packages/domain/src/safety/resolver-authority.ts` 不能直接授予 EXCEPTION_SUPPORT。新增 Referral-specific 最小适配，不改既有 Safety writer 或 C3 grant/revoke 业务。`apps/server/api/src/auth/case-read-release.ts` 为现有合法当前读锁和 release-clock 参考/复用接缝（#379 正修改，035 不写该文件）；使用时必须另证 Referral action/字段披露授权。`packages/compliance/src/feature-identity.ts` 和现有 policy snapshot/evaluator 提供服务端 feature descriptor、有效批准 policy 与 obligations 检查；不要在已打开的原子事务中嵌套一个独立授权事务。`packages/domain/src/safety/guard.ts` 的 ordinary progression guard 不等于禁止一切合法现实支持；不改 Safety 状态或复用解除权限。D6 真实外部来源未核实，不当作可用供应方；`runInternalPublicationUse` 只消费它实际涵盖的已发布专业事实，不是通用资源、外部联系或 handoff 证明。现有 assertion/observation 引用可在类型、实际事实、可追溯源和合法使用都匹配时消费；仅有 ID 或用户陈述不够。

### 2. Data and migration

SQL 为物理真相，Drizzle 为对应类型投影。候选 079 一次增量：

| 对象 | 最小字段与约束 |
|---|---|
| support_resources | resource_id + resource_version 组成唯一版本身份；非空稳定来源标识、来源版本/内容校验、批准依据引用、真实联系途径、已批准适用人群/地域/用途、有效区间（不自行推断期限）。版本内容不可被静默改写；更新以新版本或来源实际失效事实表示，不将资源有效性编码为 Referral 状态。任何披露/当前可用性取决于当前真实批准来源与适用范围，不由表存在或本地布尔值决定。|
| referrals | id、case_id、family_id、resource_id/resource_version（对应真实版本的复合引用）、status（仅六值）、version（初始 1、合法变更递增）、created_at/updated_at、必要当前证据引用；Case/Family 复合 FK 与 Referral scope 唯一约束，禁止跨 Case 或跨家庭关联；禁止任意状态改写、删除和复活。|
| case_events | 沿用追加型事件表，每次合法转换一个事件；事件引用精确 Referral/Case/Family、resource/version、from/to、transition version、actor account/person（复用已有身份字段）、实际发生时间和服务端记录时间、受控来源/证据/许可引用。使用受控 metadata 和精确身份校验，禁止任意隐私正文。对 Referral event 保证同 Referral/version 唯一且与聚合及 Case scope 一致；历史不覆盖。|
| business_audit_events | 独立审计一条与实际转换相关的最小受控元数据；服务器认证行为主体、事件及资源引用，绑定同事务的业务事实。|
| idempotency_keys | 扩充六个命令类型的有限白名单，保留现有 actor/account + command + key 物理唯一机制，scope 与规范化请求内容由 request hash 绑定；沿用既有 key bytes / reserve / complete / replay。|

没有第三份 Evidence 或审批数据库；既有事件/审计表的 vocab/metadata/RLS 扩充仅针对 Referral。Migration 必须在真实前序库增量应用、空库重建、失败原子回滚；不得重写旧 Migration 或旧枚举历史。历史资源引用保留且当前不可用时不伪造当前批准。具体 SQL 类型遵循现有 ID/version/时间规范；不复制个人证据正文、家庭 profile、权限、Consent 或联系记录为另一权威源。资源及证明来源录入不提供公开 CRUD；正式来源必须经 owner 批准的精确导入/读取通道，测试独立载入隔离证据，生产不可通过测试开关或请求字段激活。数据权利实际删除/保留仍由既有 owner 的规则执行，035 不自定保留期限。

### 3. Exact command/state contract

| Domain command | prior | next | basis |
|---|---|---|---|
| CreateReferral | none | PROPOSED | 已授权用户 + 精确已核准适用资源版本 |
| AcceptReferral | PROPOSED | ACCEPTED | 实际获准用户接受尝试；无外部行为 |
| RecordReferralContacted | ACCEPTED | CONTACTED | 获准 Staff + 真实尝试证明（含实际失败/未知的尝试结果） |
| RecordReferralConnected | CONTACTED | CONNECTED | 获准 Staff + 真正服务衔接证明 |
| DeclineReferral | PROPOSED / ACCEPTED / CONTACTED / CONNECTED / UNREACHABLE | DECLINED | 实际获准用户拒绝；资源失效不阻止合法拒绝 |
| MarkReferralUnreachable | CONTACTED | UNREACHABLE | 获准 Staff + 真实合规尝试仍失败证据 |

DECLINED 上重复拒绝为无变更重放/合法无操作，保持原事件和结果，不新增状态事件。其他任意转换拒绝。无自动过期、重开、失联推导、Case phase/status/version/outcome/closure 或 Review/Plan/Schedule 修改。记录联系与实际外部联系为不同动作；035 无外呼。Acceptance 是行为事实不是 Consent；拒绝是行为事实不是退出/结案。

### 4. Authorization, privacy, Safety, Compliance

七条 API 对应有限七种内部 action（`REFERRAL_READ/CREATE/ACCEPT/DECLINE/RECORD_CONTACTED/RECORD_CONNECTED/MARK_UNREACHABLE`，实现需与现有命名规则核对；不是增加 Domain 命令）；authorize 决定当前 action、actor、资源与 purpose，adapter 仅提供真实事实。家庭四条使用既有 FAMILY_MANAGEMENT，Account/Person 与 session epoch/expiry、目标 Family 当前成员和真实管理主体、Case/referral 精确归属及 action 可披露字段。读取不能推导 mutation。不能用 Guardian 身份、普通成员、participation、CASE_READ 或 Staff grant 代替。Staff 三条写路径需要同一真实 Account/Person、有效 session、显式 EXCEPTION_SUPPORT GLOBAL + 绑定其 parent 的 exact CASE assignment，Case/Family、能力、时间窗、状态/撤销及当前处理 scope 都匹配。Staff 无须家庭成员，不得因此获得家庭级权限。采用候选专用技术 purpose selector `REFERRAL_EXCEPTION_SUPPORT`，仅为该 action/RLS scope，不是新增业务 Consent purpose、Staff capability 或可由请求选择的授权。新增窄 Staff Referral scope 解析/校验与 RLS（079），复用 C3 的同一账户和 grant/assignment 序列化边界；staff purpose 不继承 household family context，现有 Safety scope 不扩展。上下文不能替代数据库当前有效 assignment 校验。RLS FORCE、运行角色非 owner/NOBYPASSRLS，跨 Family/Case/Referral 与错误/过期权限均拒绝，Staff 只见必须的命令/事实，不获得家庭表、原始证据、任意事件的广泛访问。只有合法命令写入；不得以宽松 SELECT/UPDATE 或新增独立授权库解决权限问题。

对实际需要的处理验证既有 Consent purposes：UNDER_14_GUARDIAN_CONSENT / DIGITAL_USE_SUPPLEMENTAL_ASSESSMENT 只在其实际已批准处理 scope 内有效，不授权外部联系/披露，onboarding 同样不扩大。当前真实适用年龄、主体/guardian、notice/policy/version/consent chain、处理范围、接触/披露许可、高风险/PIPIA/合规 obligations 与 source currentness 必须经真实 owner 事实核对。可合法不涉及额外许可的最小读取/拒绝不附加虚构门禁。对合法处理 scope 以现有 feature descriptor/evaluator 在同一 checked-out transaction 验证，未批准 scope/obligation/必要许可缺失则仅阻断实际受影响动作；未知年龄等在适用时 fail closed。无一刀切年龄新政策或新 Consent purpose。Safety Hold 下真实、已批准、符合权限的支持路径可独立合法使用；普通推进仍阻断，不执行 ResolveRisk/WAITING/旧 Plan resume。依赖缺失返回真实不可用，不构造原因、电话、专业人员或新 Safety 判断。

### 5. Resource/occurrence evidence source seam

候选在 `packages/domain/src/referral.ts` 定义有限 server-owned proof/verification contract，由 `apps/server/api/src/services/referrals.ts` 组合现有 source owner；生产无获准来源时确定性 UNAVAILABLE。最小资源证明须解析 exact identity/version/source approval/内容一致性、真实联系途径、适用人群/地域/用途和有效性；批准与实际可用性各自证明，不能由版本存在推出。联系事件证明解析不可变来源身份、source version、Referral/Case/Family/resource exact scope、实际 occurrence 时间、真实方式及对象、实际行为主体和记录主体、观察结果、当时 lawful permission/approved resource 及当前合法记录/使用依据。当前资源过期不抹除过去合法联系；没有当时依据则不补造事实。CONNECTED 证明须确证服务实际衔接，不能把尝试、工单、发送、点击、预约意向或单独 Staff 自述当作证明。UNREACHABLE 须可核实同一 Referral 的真实合规尝试及实际失败；不设次数/时限/渠道新规则，不以沉默或技术错误推导。真实联系尝试即便未成功也可以 CONTACTED，但不等于 CONNECTED 或 UNREACHABLE。事件引用只做 locator，客户端不得声明来源有效、授权、人员资格、时间、结果或批准；服务端解析可信 owner 输出。权限/证据不确定、拒绝、不可用与真实错误分开。实际来源必须提供同事务可验证的当前性/撤销顺序或 owner 保证的真实线性化保护；只给缓存、签名、最后一次网络查询或 TTL 不足。没有这种保证时，相应真实操作保持 BLOCKED，而非扩大授权或模拟成功。

隔离测试：真实 PostgreSQL 上由测试设置者建立非个人、明确 provenance=TEST 的资源、实际模拟事件原始记录、许可与批准依据；test-only source adapter 必须真实解析已持久化的精确记录并参与同事务 currentness/撤销校验；不得只返回 true、仅 mock authorize 或在生产配置、请求字段中开启。真实认证身份、Family、C3 grant/assignment、适用政策及 Consent 走既有实际机制。合成证据不可能成为生产资源/人员/服务事实；机制正例及真实世界验收分别记录。

### 6. Transactions, idempotency and concurrency

所有写入使用同一 checked-out client/事务，服务端 session 绑定 → 作用域/action 授权 → 必要来源/许可/合规/Safety 验证 → 幂等 reservation 与期望版本判断 → 受保护转换 + case_event + audit + minimal receipt → 原子提交。实际锁顺序遵守当前 C3/账户、家庭读写、Consent/来源 owner 的锁顺序，锁等待后使用新鲜授权查询；不得以旧 repeatable snapshot 充当撤销后事实。对于外部来源不能同库锁定，必须有真实受信线性化协议，否则相关能力不可用。最终写入/读取释放前 revalidate 实际时钟、actor/session、权限、scope、来源有效性、许可及当前版本；不可只在 HTTP 入站时检查。以真实两连接屏障证明撤销先提交则无写/私密输出，操作先获得合法锁并提交则保留历史观察，后续请求重新验证。竞争写入以 Referral version 与条件更新保证同一合法转换至多一次；Case version 不随 Referral 改变。Resource/Referral 不同版本不混用，其他 Referral 不受影响。每命令采用现有幂等 key 规则（`cases.ts` 中 key bytes、`acquireIdempotencySlot`、`completeIdempotency` 复用，不改其实现）；canonical request hash 包含 exact Case/Family、Referral（创建时 resource/version）、命令语义请求及 expected version。相同 key + 同请求只有授权仍有效且可合法披露时返回原 receipt，不产生新业务事件；不同 payload 同 key conflict，未知/poisoned slot 不伪造成功。合法 replay 与新命令 stale conflict 分开；拒绝已 DECLINED 不伪造新事件。真实事务内注入 history/audit/receipt 任一失败，全部回滚，失败后合法重试。GET 不创建 referral、事件、audit、receipt、基线、或其他业务记录；仅合法完整范围可答真空；source unknown/denied/unavailable/error 不当作空结果。缓存禁止释放已失权数据。

### 7. API / Contract Impact

精确七条（`/api/v1`）与现有认证/strict Zod/OpenAPI conventions。候选 transport 决策：Create 以 existing `If-Match: "case-vN"` 检查目标 Case 期望版本（只读，不修改）；其他 5 POST 使用新 Referral 聚合版本 ETag `"referral-vN"`，保持现有严格正整数范围校验（不是新命令/状态）；全部 POST 使用现有 Idempotency-Key。GET 公开最小已许可集合，不创建状态。具体请求/响应投影：

| HTTP route | request body | authorized response |
|---|---|---|
| GET /api/v1/cases/:id/referrals | none | 200 合法完整 items（可为空）或明确未完整核实/不可用的受控投影；不得以 200 空掩盖事实缺失 |
| POST /api/v1/cases/:id/referrals | resourceId, resourceVersion | 201 最小 Referral receipt |
| POST /api/v1/cases/:id/referrals/:referralId/accept | strict empty object | 200 receipt |
| POST /api/v1/cases/:id/referrals/:referralId/decline | strict empty object | 200 receipt |
| POST /api/v1/staff/cases/:id/referrals/:referralId/contacted | evidenceRef | 200 receipt |
| POST /api/v1/staff/cases/:id/referrals/:referralId/connected | handoffEvidenceRef | 200 receipt |
| POST /api/v1/staff/cases/:id/referrals/:referralId/unreachable | non-empty evidenceRefs (真实合规尝试及失败依据，不指定次数) | 200 receipt |

Ref 采用有限 locator `{sourceId, recordId, recordVersion}`，每项为非空规范化不透明标识，最多 128 UTF-8 字节、无控制字符或自由文本；sourceId 必须是服务端已准入的确定来源，精确引用不可变记录版本。现有 Evidence 引用只能在实际符合该证明语义时适配。不能接受任意 URL、证据对象或批准参数；locator 不等于证据验证。最小 receipt：id、caseId（已授权）、status、version、recordedAt；资源版本及可披露资源信息通过受控 projection 返回，不发送 Staff 身份明细、原始证据、Consent 内文或其他家庭信息。mutation receipt 不是当前事实投影；GET collection 使用 `resultKind: COMPLETE` 与 items 数组（确实完整授权范围才可为空），或 `UNKNOWN/UNAVAILABLE` 且不返回虚构空集合/数量。Item 为 id/status/version/recordedAt，以及合法资源 projection id/version、availability CURRENT/UNAVAILABLE/UNKNOWN；仅在当前合法可披露且已验证时展示批准的 displayName/contactPath，历史最小身份仅在合法时保留。上述为投影 discriminants 而非 Referral 状态。不把历史 CONNECTED 当当前证据；无权不返回可探测存在性的 item。使用现有错误信封与 code map：401 UNAUTHENTICATED，403 FORBIDDEN/适用既有 Consent denial，404 CASE_NOT_FOUND（不存在和不可访问目标一致遮蔽），409 STALE_CASE_VERSION/IDEMPOTENCY_PAYLOAD_MISMATCH/现有 CASE_PHASE_CONFLICT（仅 Case 语义实际匹配时；Referral 独立状态冲突需要有限新增业务错误映射），422 VALIDATION_ERROR（非法 shape/证据输入），503 DEPENDENCY_UNAVAILABLE（真实依赖不可用，遵循现有 whitelist），500 generic redacted INTERNAL_ERROR。不能用不准确的 Case error 掩盖 Referral version/state；计划新增 `REFERRAL_VERSION_CONFLICT`、`REFERRAL_STATE_CONFLICT`、`REFERRAL_RESOURCE_UNAVAILABLE`（409）、`REFERRAL_EVIDENCE_INVALID`（422）及 `REFERRAL_NOT_FOUND`（404，存在性遮蔽一致），只在现有统一 error-handler owner 路径正式共享准入后扩充；同时把六条 POST 精确注册到 strict JSON parser error contract，保持既有错误/电话合同不变。当前该文件为 012-digital-use-assessment-runtime 的 exact FEATURE 路径，须保留原 owner 并限定转换为 SHARED，未获得准入不得写。所有响应 no-store；OpenAPI 七路径精确生成/对比，原合同语义不变。

### 8. Downstream fact contract

提供 server-only readReferralFacts / verifyCurrentHandoff（不是新 public API/Domain mutation）。输入为已授权 consumer 的真实 actor/action/purpose、exact Family/Case/Referral 与期望当前版本，由统一授权及来源保护重新验证，不能用 consumer 名称绕过。输出仅当前真实 Referral 状态/版本、可披露精确资源版本及适用性、获准事实引用、明确 unavailable/unknown/denied/actual error 或完整空。HANDOFF 可消费条件为当前 CONNECTED + exact scope/version/resource + 仍可合法使用的真实 handoff proof；历史 CONNECTED 后 DECLINED、其他五状态、假/陈旧/撤销/不匹配证据均不得作 EXTERNAL_HANDOFF_COMPLETE 正例。历史记录保持原样。Review owner 保留 REFERRAL next_action 并保持 REVIEW，Closure owner 独立判定及写入，FE-003 owner 自己映射真实当前/不可用支持投影；035 不写其实现、DTO、Case 状态或关闭依据，不冒充实际端到端通过。

### 9. AI / RAG / Eval Impact; Async / Notification / Side-Effect Impact

无模型、prompt、RAG、eval、agent、自动任务、队列或联系/通知发送；仅接受经验证的已有发生事实。不存在仅靠客户端请求触发外部副作用的路径。验证 audit/history/receipt 回滚及无 Case/外部联系副作用。

## Project Structure

Mode B 候选有限写集与所有权增量见外部 `ownership-proposal.json`。新增 6 个精确 production paths（migration、domain schema、domain、contract、service、route）；共享 10 个精确已有 production paths（schema index、domain index、domain idempotency、authorize、authz、app、error-handler、OpenAPI spec、生成 JSON/d.ts）。不改 `cases.ts`、API idempotency、contracts index、Safety/C3/D6/Review/Closure/FE-003 owner files；既有直接 import schema 模式减少公共改动。tests/scripts/specs/change-binding 属现行 governance 分类中的非 production 路径，仍限定实际写集；静态 guard 只增加 Referral owner 精确允许接缝并保护新表及写入口，不删除现有 Safety scope 检查。G1 清单只新增必要用例；迁移清单测试只增加本 Migration 的必要差量；OpenAPI comparator 接入新的冻结合同，不降低已有检查。共享文件先核对 #388/#387/#380/#379/#370 的最新实际变更；#385 已合并，其新增 workspace binding registry 规则必须完整保留，保留所有原 owner 规则，不抢占其他 Slice 路径。任何新增写路径若非已批准范围，先回到治理准入，不能靠运行中自行扩张。规划 PR 只含 spec 原件、plan/checklist/tasks 与合并后的 registry 有限差量；不在规划 PR 添加 change-binding 或实现。实施 PR 由 owner 正式授权后建立，按实际 diff 写唯一 change-binding。

## Verification Plan

所有命令和证据均为待开发验收，不在计划阶段运行 Migration 或编写业务代码。仓库 test harness 以实际 DB 连接/真实非 owner runtime role、可重复隔离数据和真实认证 HTTP 为基础，复用现有 C3 管理授权、真实政策/Consent 创建和认证辅助；不要改变权限机制以获得正例。

| Gate | Required checks |
|---|---|
| I 资源与用户决策 | domain 允许/拒绝矩阵；真库迁移/约束/RLS/审计/幂等；真实用户 HTTP 201/200/403/404/409/422/503；用户 create/read/accept/decline 正例、资源撤销/失效、合法空 vs 不可用、GET 零写、未授权主体；冻结 Case 前后对比。|
| II Staff 和消费者 | 真实 C3 GLOBAL/CASE grant/revoke 及真实 session，合成原始证据 resolver；CONTACTED、CONNECTED、UNREACHABLE、任意状态拒绝正例；无 household membership 的 Staff 正例及其他 capability/无/过期/未来/撤销/wrong-case/parent mismatch 反例；实际证据/许可/资源时点、伪造/跨范围/陈旧来源；Safety Hold 支持与普通推进隔离。|
| Full transaction acceptance | 双连接屏障：同 key、不同 payload、竞争状态版本、revocation-first / operation-first（Account、assignment/parent、resource/permission/evidence 所有实际相关保护边界），注入事件、audit、receipt failure 与合法重试；直接 app-role RLS 验证、读释放当前性；Case/Outcome/Closure/Review/Plan 无写。|
| Consumer | 当前真实 CONNECTED 正例；其余五状态/历史/撤销/错误 Case/资源/版本/不可用/denied/error 反例；下游事实合同真实数据库消费测试（不假接线）；零原 owner 生产文件改动。|
| Tooling | `bunx vitest run --allowOnly=false` 指定新增 domain/db/integration/architecture 测试及相关现有 migration/RLS/C3/Safety 回归；`bun run typecheck`、`bun run guard:static`、`bun run openapi:generate`、`bun run openapi:check`、`bun run verify-all`；按既有 G1 inventory/canonical 流程更新/核对实际用例，正式 CI 所有必需检查及两个 G1 分片通过，记录 exact Head/Base/tested checkout/tree/run/attempt。|
| Actual admission/operation | 生产资源精确批准/当前有效性与实际适用 scope；真实 Staff 职责、grant/assignment；真实 lawful processing/contact/disclosure/required Consent 与来源撤销保护；实际尝试/衔接/失败事件及真人服务观察；原 owner 的 Review/Closure/FE-003 集成、完整 U19、生产审批另列证据。无实证则 BLOCKED/NOT VERIFIED，不用技术 fixture 替代。|

## Rollback / Recovery

SQL migration 事务失败原子回滚；上线后的历史和来源不得因回退代码而删除或篡改。按现行兼容迁移、备份/恢复和 Owner 批准流程处理真实生产变更；本阶段不执行。任何授权/来源失效即时阻断对应新写/输出，不篡改真实历史，不自动改变 Referral 状态；重试须真实重新授权及同一命令幂等。实际操作不可用时返回明确结果，不能降级为无权限成功。

## Complexity Exceptions

无批准例外；不增加架构。需要实际外部来源 owner 的输入与受信撤销保障，是已冻结 FR-013 的外部准入依赖，不是发明专业规则的许可。若具体 scope 需要新增业务权限、Consent purpose、产品转换或专业判断，则阻断该受影响动作、标记 NEEDS UPSTREAM DECISION。当前尚无证明必须修改 Authority 的实质冲突。候选的 transport error/technical purpose/ownership 仍须正式校验。

## 最新有限漂移核验（冻结前更新）

#385 merge `4b1b0bcf12af99b2b36dcf9254e79553e3df508f` 直接继承 #384 `6899ece9c4226140a7805eb214b6311ab46ec796`。#385 新增的 `a2001-workspace-binding-028` 及 #384 的既有治理增量均已保留。基于 Main Registry Blob `9c807b8dcb471c06b8ded799f25b36ba706c8569` 应用有限增量，180→186 条；四份 Authority 与 authority-inputs Blob 一致。全部开放 PR（#388/#387/#386/#380/#379/#370）实际路径已核验。#370 使用 076，Main 有 077，#387 使用 078；079 未发现占用，按本候选的精确路径申请准入。#388 的交集仅 G1 inventory，其余共有路径按现有 owner 协调。候选 CI、受测身份及正式签发记录见原 PR。
