# Phase 5 / C3 — Staff Assignment Control Plane

## Upstream Traceability

- [V1 Product Requirements §22.2 and V1-C34](../../Docs/V1产品需求.md) define explicit, scoped, revocable and auditable Staff authority.
- [V1 Technical Design §28.10, D8 Staff contract and Phase 5](../../Docs/V1技术设计.md) define authentication, authorization, operational bootstrap and the Phase 5 boundary.
- [P2-AUTH-010](../phase2-authority-contract-foundation/spec.md) freezes the StaffPrincipal and SERVICE_CONTROL contract.
- [Slice 16](../016-psychological-behavioral-intervention-contract-authority-reconciliation/spec.md) and [Slice 17](../017-professional-knowledge-foundation/spec.md) establish the existing professional consumers and independent qualification and approval gates.

## Scope

C3 covers controlled Staff Authority Grant, Revoke, Read and durable mutation audit. The prerequisite registers implementation ownership. Delivery of the commands and their evidence belongs to the subsequent implementation.

| Requirement | Contract |
| --- | --- |
| C3-01 | Authenticate through the existing Account/session boundary and resolve a server-owned StaffPrincipal. Require current valid SERVICE_CONTROL for grant, revoke and internal inventory read. Enforce no self-grant, self-expansion or acquisition of business capability through a management action. SERVICE_CONTROL does not confer SAFETY_RESOLVE, PROFESSIONAL_REVIEW or other Staff business capabilities. Initial SERVICE_CONTROL bootstrap belongs to the auditable deployment operations boundary. Bootstrap execution is outside this slice. |
| C3-02 | Use staff_assignments as the single authority truth. Preserve the existing seven capabilities (PROFESSIONAL_REVIEW, SAFETY_REVIEW, SAFETY_RESOLVE, DATA_RIGHTS, QUALITY_REVIEW, EXCEPTION_SUPPORT and SERVICE_CONTROL). |
| C3-03 | Grant validates exact account/person binding, capability, validity window and scope. A CASE assignment must reference the exact GLOBAL grant for the same identity and capability, and the family must match the Case. |
| C3-04 | Revoke uses the existing revocation fields and preserves history. A revoked GLOBAL grant invalidates dependent CASE authority through existing parent validation. |
| C3-05 | Read answers Account/Person capabilities, Case assignments, parent links and effective status from current identity, Account status, wall-clock validity and the authority graph. Revoked, expired, future, disabled and invalid-parent authority fail closed. |
| C3-06 | Each grant or revoke mutation atomically records a durable Business Audit event with operator, time, target identity, capability, scope and applicable Case and parent references. Audit excludes credentials, secrets and unrelated personal or professional content. |
| C3-07 | Safety continues to require GLOBAL SAFETY_RESOLVE and an exact CASE SAFETY_RESOLVE assignment. Intervention and Professional Knowledge continue to validate their exact current GLOBAL PROFESSIONAL_REVIEW authority. Independent professional qualification and approval checks remain required where applicable. |
| C3-08 | Reuse existing command idempotency. Exact replay is stable and changed payloads fail closed. Mutation and audit roll back together. Preserve AUTH_ACCOUNT and AUTH_ROW serialization with downstream consumers. |
| C3-09 | Use bounded internal commands. Generic public admin APIs, arbitrary runtime table mutation, a second authority model, Admin UI, HR, credential management and D6 are outside C3 scope. |

## Acceptance Scenarios

- A current SERVICE_CONTROL operator can administer authority within the frozen contract. Ordinary Staff, Family users and inactive operators are denied. Self-grants and self-expansion fail closed.
- A valid GLOBAL grant and a correctly linked CASE assignment are visible as active. Incorrect identity, scope, capability, Case or parent is rejected. Read distinguishes revoked, expired and future rows from active authority and excludes disabled or invalid-parent authority from active results.
- Revocation preserves historical rows, is stable on repeat, and immediately affects subsequent consumer checks. Safety observes both grant and revoke. Intervention and Professional Knowledge observe exact current Staff authority and retain independent qualification and approval gates.
- Grant and revoke replay never duplicate audit. A reused key with a different payload fails closed. Failure between mutation and audit rolls back the operation. Competing authority mutations and consumer decisions serialize via existing keys.

## Acceptance Evidence

The implementation PR must provide exact-head evidence for the task verification contracts, scope and ownership validation, and consumer regressions. All implementation acceptance remains pending.

## R-01 Session validity when Grant and Revoke commit

The [Owner decision in #394](https://github.com/pyxm1618/xiaoshuyin/issues/394#issuecomment-7584536055) clarifies only the existing C3 Grant and Revoke commands under V1-C34, V1 Technical Design §28.10 D8, P2-AUTH-010, and C3-01, C3-06 and C3-08. [Original handoff](https://github.com/pyxm1618/xiaoshuyin/pull/91#issuecomment-7558308224)

- **C3-R01-01** After any waits inside the transaction, the server must confirm that the verified session is still valid at the last authorization check before allowing commit. Use the existing session expiry comparison. If the session has expired, return the existing `401 UNAUTHENTICATED` response and roll back the whole transaction. The assignment change, Business Audit event and new success receipt must have no durable effect. Passing the last check allows the transaction to complete. Response delay does not change the committed result.
- **C3-R01-02** The same Staff operator can retry the original key and payload with a new valid session and current authority. A committed attempt returns its existing receipt without another mutation or audit. An attempt rolled back for expiry can complete once on retry. Reusing a committed key with a different payload follows the existing conflict contract.

Acceptance covers both commands with a session valid at the last check and with a session that expires while the transaction waits. Check the HTTP result and the persisted assignment, Business Audit event and success receipt. For each command, check retry after rollback and replay after success with a new valid session, including the exact-payload conflict control.

## C3-TGT — 已部署且当前可管理的授权选项（私有候选，待 independent Audit 1）

**依据**：Owner 北京时间 2026-12-27 07:56 有限只读选择授权；V1产品 §22.2、V1-C34/C35，V1技术 §28.10/D8，P2-AUTH-010，C3-01–09/R01。此增量不是人事目录。长期两总纲只约束 V1，不引入 IAM/CRM、新角色、专业资格判断。基线 integration/dot-v1 efa8b919bace1b7b29ad84076d561218b0b19ed8 / tree 8a10016ddd692a2c53f4e84ebb594757c7062f2b；不改 Main 或 #490。

- **TGT-01** 唯一新增只读 GET /api/v1/staff/capability-grants/targets，operationId=listStaffCapabilityGrantTargets。不接客户端查询（含 ID/case、after、搜索）、body、部署版本或许可；不缓存（所有响应 Cache-Control: private, no-store）。显式 exposeHeadRoute:false；HEAD 不注册也不执行选择/source。Bearer 经原 session + GLOBAL SERVICE_CONTROL；非登录/失效会话 401、已登录但无现势权限 403；不因来源未配置向未授权人暴露源状态。严格拒多余筛选/正文，不查询他们指认的对象。框架若先拒无效 GET body，以确定性 4xx 不执行 handler 为准。
- **TGT-02** 服务端只接受部署方、同环境、确切操作者 Account/Person/现行控制 grant 下的完整有限许可集合；已部署确认的人员身份、可管理的动作和精确范围、有效期及经批准可辨的非私人别名都须有可追溯出处。部署工作人员目录与有效权限不是同一事实。每名目标必须是部署确认的既有工作人员，并以当期真实独立证据确认 exact Account↔Person 绑定与 Account ACTIVE；已有有效 Staff 权可供核实，不要求已有活跃 grant。仅历史/未来权或首次授予时，旧库存不能证明绑定和 ACTIVE 则须另有可信部署证据保持至判定点；不能据此认定非Staff或伪空，缺证即503。操作者本人任一 identity 坐标均须排除；以家庭、职业、账号存在或有通用控制权推算的人员一律不列。来源不授予任何实际权限。
- **TGT-03** 返回且仅返回 {items: Choice[]}，0..20；无 total、全库计数、游标、账号名册。严格不含额外字段。Choice 有两型：
  * {action:"GRANT", displayLabel, grant}，grant 逐字复用 staffGrantRequest 的严格分型：GLOBAL={accountId,personId,capability,scope:"GLOBAL",validFrom,validUntil}；CASE 在此基础上 scope="CASE" 并增加 familyId、caseId、parentGrantId。这里的 ID 仅是原命令必需的不可猜测标识；不含家庭姓名、成员资料或正文。validFrom/validUntil 是批准模板的确定时间，不是每次刷新时的“现在”；统一规范 UTC 同一瞬间，同一意图刷新稳定。七种既有枚举不扩张。
  * {action:"REVOKE", displayLabel, grantId, capability, scope:"GLOBAL"|"CASE"}，grantId 指真实 ACTIVE 分配；不需要目标账号或家庭、case 或父链 ID 才能提交二次确认的撤回 POST，均不向客户端额外输出。capability/scope 为供人确认的显示事实。
  * displayLabel 是部署审核的安全职务/范围别名；需让操作者分辨具体员工及作用范围，不使用实际姓名/联系方式、家庭名/成员、Case正文、账号展示名、内部审批记录。每项 1..64 Unicode 字符，纯文本、禁止控制/方向覆盖字符，按显示归一化且与 action/capability/scope 组合不歧义；安全性须经部署认可别名集核对，不能只靠正则。不得用伪造资格定义“专家”。稳定身份以原 GRANT 完整规范 body 或 REVOKE 的 grantId 为准，不以标签、排序、来源 revision 充当授权或新命令；同刷新不清既有回执/生造新 key。
- **TGT-04** 每项逐个与独立的部署核准工作人员/可管理范围、现行确切绑定、Account 状态、DB staff_assignments（允许可信证据下为空）及精确父链求交。GLOBAL 不得由 CASE 许可扩张。CASE grant 要求认可的真实 Case↔Family 及权限对象，父 GLOBAL 必为同一 Account/Person/capability 且当前有效；保证在本模板允许的有效区间内父链、部署许可均覆盖。不存在的两个 UUID 不等于 Case 证明。原窗口重叠/已生效/未来冲突不应给作可授选项。撤回与真实分配 id、状态、身份、能力、范围和父链核对；不显示历史/未来/过期/父失效项。GLOBAL 撤回会使同父的 CASE 权限失效；除明确可撤该 GLOBAL 外，所有目前或未来可能受撤回影响的有效/已排定依赖必须属于同一操作者明确已许可的影响范围，否则不列父项；未知完整性则不可用。不读取其它家庭业务字段。
- **TGT-05** 可信、完整、现时、严格限制在该操作者许可范围内的结果可以是 200 items:[]。缺来源、过期、错误环境/操作者绑定、来源不完整/重复冲突、不可辨/不安全标签、范围证据前后不一致、超出上限、无法完成现时检验 → 原 503 DEPENDENCY_UNAVAILABLE，不返回部分数据、旧缓存、源身份、列表或内情。明确合法的 source 收窄/移除选项、权威证据确认目标 Account 已非 ACTIVE、明确的模板重叠等为**确定不可选**；仅无 ACTIVE staff assignment 不是不可选结论，从完整新结果剔除，不把未知证据伪装为零。已撤操作者返回 401/403 而非 []；不把基础设施失败误装业务空集。
- **TGT-06** GET 零业务写，点击/选中不授权。原 grant/revoke 路径/幂等/审计/副作用完全不变。POST 依现行 029 最终验证会话、操作者及各自既有约束；原 grant 校验 no-self、窗口、CASE父、约束；原 revoke 按分配 ID 且保留历史和重放。新选择源不是 POST 的许可参数；源移除不等于撤销历史授权，也不保证另一路已有权限发送原始 POST 时会被新源拒。要限制旧命令的写权限是另一项授权，本次不做或宣称。未配置真源则生产选择不可用，Stage A 仅合成。
