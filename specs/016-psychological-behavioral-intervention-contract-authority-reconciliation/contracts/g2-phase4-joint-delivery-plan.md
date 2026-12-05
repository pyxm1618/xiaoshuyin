# Slice 16 G2 / Phase 4 联合交付增量 Plan

## 依据与优先关系

本计划仅实施冻结 Spec 的 J01–J07，验收为 JA01–JA07 和仍有效的 G2-AS01–AS08。沿 Draft #320 `codex/limit-intervention-fact-reads` 的一条实施线，继续已有 016、T004–T007、057／062／054 和 #354 G1。上游为总产品 §25、§31A，总体技术 §13、§19A，V1 产品 §2.7A、§18、§19A.2、Case E/G/I、V1-C20/C22/C25/C28/C35/C37/D42，V1 技术 §9、§12.8、§29.2、§29.5、§32.9A。范围涉及 016 T1603–T1607、T1609/T1610 与 D6 IPU-T05/T08。PostgreSQL 18、现有 Fastify、Drizzle、node-postgres 和 pg-boss 沿用。

| 输入 | 核验身份 |
| --- | --- |
| #320 Spec Freeze Head / 父实现候选 / 冻结时 Main 与当前 merge base | `8d53a001d49d31671c8b13ce0f430e40b9d9bc49` / `8286dfea22fe6233e8ea9a6249140629f969d61f` / `2c0265b36798fd2c99fe606d7fed71f5c078188f` |
| Original 016 / G2 / Joint Spec Blobs | `5bc22645af2008d6f774e39f57bae391fa2543c7` / `fbe8ca14193ab579f003247746d1438f4f4e0d6a` / `0d1ce561555db499c1b9f9bbad8b25a6013f4023` |
| 四份 Authority、016/G2/Phase 4 原冻结 Plan、Checklist、Tasks 与主要合同 | [联合 Spec §1](g2-phase4-joint-delivery-spec.md#1-冻结范围和依据) 所列精确 Blob。沿用 B1/B2/B3、T006、T007、受信写入 §4 与 Consent serialization 合同 |
| 工程治理 / G1 | [#330](https://github.com/pyxm1618/xiaoshuyin/pull/330) 已合并 `ceab3a8ff9ea2e0a21df49fc68708aa1f5559c36`，[#354](https://github.com/pyxm1618/xiaoshuyin/pull/354) 交付 `f7f8f6aba64425eb30292d814958bfec934f2dc2` 在当前祖先链 |
| 规划提交前重新核验 Main / Ownership | [#357](https://github.com/pyxm1618/xiaoshuyin/pull/357) 合并后 Main `5f92ddfe05f9ce6a5f86c577f4c1d0ed71d4d618`，Registry `cd8aa148ac7f98be0fc86b19b3c3be7179383889`，差异仅 Slice 29 文档和 `apps/server/api/src/ai/context-builder/build.ts` 的 exact grant。本次相关生产和冻结输入核验继续有效，按 #330 保留原 merge base。 |
| 正式历史验收 | [55 失败日志](https://github.com/pyxm1618/xiaoshuyin/actions/runs/47494812721/job/145595603652)，Attempt 1，实际测试合成提交 `14b3a453872a55026bffaec4ef460ff9677a8a3b`，Tree `74f6561354dfffeb154d457bf4c7fea4f07077a7`。[制品](https://github.com/pyxm1618/xiaoshuyin/actions/runs/47494812721/artifacts/15922662420) |

J01/J02 及本 Plan §1–§4 取代旧 G2 Plan §5、Checklist C08/C09、Tasks G2-T02/T03/T05 中普遍无期限提交限制，以及原有限 rollback-only 正路径。J03–J06 与本 Plan §3–§5 取代旧 Plan §6–§8、Checklist C11/C13/C14、Tasks G2-T04/T05 中把 Phase 4 排除于 #320 和仅验旧消费者拒绝的指令。J06/J07 以本文件的实际路径、根及准入为准。下游实施执行联合 Tasks。原 G2 精确映射、事实语义、无越权、G1 复用及其余历史验收继续生效，原 Blob 保留。 [Spec Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/320#issuecomment-7435112675) · [原 G2 Planning Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/320#issuecomment-7433026637)

## 1. 同一事务与失败传播（J02、J07）

- 按入口复用现有 `withDrizzleIdentityTransaction`（Phase 4）及既有 016 standalone RLS 事务。服务的根继续负责自身 RC callback、身份、业务顺序和返回，通过紧贴该次现有事务调用的 016 server-only 包装只登记保护与结算。Drizzle 只借一个 `PoolClient`，从真实 SELF_IDENTITY 验证 Account→Person 后，Phase 4 原样建立 FAMILY_MANAGEMENT。无第二事务、隔离级别切换、新连接、Staff 冒充或回调事务控制。在 016 的 server-only 服务导出 `withCaregiverProtectedUseTransaction<T>(pool, actor, run)`，固定 SELF_IDENTITY 和既有 WithDrizzle owner。`run` 得到同一个 `(tx, client, scope)`，scope 只有本次受保护的续体和判定，没有事务控制。单独的 016 standalone 入口从自身现有已认证事务获得同类私有 scope。禁止从现成裸 client 创建、注册或恢复 attempt。事务 callback 从私有构造获得一次性能力，绑定真实 client、backend 及该次 `pg_current_xact_id()`，每次受保护操作验证作用域。可在同一 attempt 中复核同一已保护依据，禁止创建并列 attempt、跨 client/物理事务复用或将能力放入回执。callback 离开时使能力失效，保护所有者继续等实际结算。
- 016 把精确 Owner 前置、受保护实际事实读取、确定性判断和必要审计收口为内部续体。Phase 4 从同一续体完成所有依赖当前资格的工作和最终复核。旧 `preview/evaluate...InTransaction` 若保留作旧调用兼容，裸 client 一律不能授权真实 facts 或 ALLOW。现有 `ProtectedInterventionUseAttempt` 的公开构造器、`createProtectedInterventionUseAttempt` 和 `requireUnbounded` 生产参数退役。测试仅能经 `tests/` 实际拥有的根强制回滚，在精确触发原期望检查后核对持久状态。生产不存在由请求、调用参数、环境或测试模式选择减弱结算的入口。
- 根内保持单向失败状态。进入保护后的拒绝、期限失效、保护或 SQL 异常在产生处先使 attempt 不可提交，再传播原错误。保护续体外层和 Drizzle callback 退出前分别检查这一状态，即使下层捕获也重新抛出且整笔回滚。根成功路径末次数据库复核还必须成功，从而排除 PG 已标记 aborted 而把 COMMIT 作为 ROLLBACK 命令结果的情况。安全的前置拒绝可以得到原业务错误和已授权的非正向审计。目录中可靠的单项未批准、独立业务过滤和预期空态是集合判断的合法结果。禁止用 savepoint 把保护失败恢复成成功、将冲突变成永久禁止或返回任何尚未提交的业务结果。
- G1 用 #354 的原 `withInternalPublicationUse`。保留 actor AUTH_ACCOUNT try → exact Knowledge version/revision SHARE NOWAIT → 从持久证据取得 reviewer 并尝试 AUTH_ACCOUNT → 独立顶层 RC 语句重新验证 → 保守往返计算和 callback 尾部检查。按现有 072 只读精确校验取得 G1 有效截止，发生在同一 client、已取得 G1 锁时，只用于收紧窗口。发布／退役／替代／依赖失效以及 Staff／Account 变更沿实际写方锁串行。016 独立的专业资格和批准来源分别验证原 G2-S02 精确语义、来源版本、proof/artifact、reviewer/Staff/scope 和时间，分别提供可核验的保护直至外层结算。旧 point provider 或单个 G1 证据均不能授权事实。禁止跨网络等待、权限切换或临时借其它 Owner 事务。
- 已知 COMMIT 或 ROLLBACK，才结束对应独立来源的保护。连接异常可能未收到 COMMIT 回执。PG 同库保护自然随物理事务结束，淘汰坏连接，由所属数据库或独立 Owner 确认结算。需要跟踪的外部保护在本次真实 XID 上登记，保留至可信主库的 `pg_xact_status(xid8)` 或该 Owner 的等价确认返回 committed／aborted。in progress、查不到、证据超保留窗口、故障切换后无法证明同一数据库结算时继续保护并交 Owner 对账。无这种能力的真实源默认不可用。查询结算在失败根之外，属于观察而非第二个业务事务。HTTP 未知不报成功，也不报告已回滚。下一次用新验证会话进入原作业的 Account/Family/Case 和同一幂等键/规范请求，等原幂等串行化后核查已提交 receipt 和 exact 持久业务。已有结果仍要当前授权才披露，确认可重新执行时才发新凭据。避免未确认的自动重做、旧签名或旧保护复用。 [PostgreSQL 事务状态](https://www.postgresql.org/docs/18/functions-info.html#FUNCTIONS-COMMIT-TIMESTAMP)

## 2. 期限与实际操作（J01、J02）

| Owner / 时间 | 约束的真实操作和时钟 |
| --- | --- |
| 独立资格、独立批准、Staff，内部发布生效区间 | 当前状态和精确适用范围从原 Owner 确认。最早适用的截止覆盖实际条件事实读取、计算结果的采用、当前写入、审计、应受保护的回执和投影及原最终复核。窗口为 `[from,to)`。状态的撤回锁继续到物理结算。未来生效的集合成员另约束当前目录的完整性，见 §3。 |
| 用户会话 | 核对原已验证 Account/Person、session epoch、exp。重新登录不升级旧 epoch。Account SELF_IDENTITY 的 SHARE 同步注销/禁用。等待后、受保护读写及各入口原尾部用 DB clock。Catalog 正向也传相同现有 session。历史披露继续检查该次现行会话与独立授权。 |
| 签名凭据、密钥 | 仅新受信写入使用签名。保持原单次任意输入不可控制的 HMAC、操作/上下文/XID/目的/请求/结果 ID/幂等绑定。DB `issuedAt` 后最多 30 秒，发行可用截止为会话、批准与其他适用 Owner、Goal 保护事实、当前锁住的签名 key 截止之最早值。利用 G1/独立证明和已有业务 Owner 的真实最早截止收紧签发与 SQL 时钟，原批准 provenance 字段及签名协议的意思维持原合同。保护先取得则 key 退役的写方等到实际结算。保留 057 和 054 原实际 SQL 校验及 callback 最终 credential 检查。062 的签名和 key 用于 062 写入和其 SQL 尾部，随后入队/投影/回执由各自仍需的会话与业务 Owner 期限保护。普通历史、目录和回执重放没有新签名或旧 key 要求。 |
| Consent、Compliance、Participation、Goal 保护条件 | 实际 Owner 当前 scope/版本、依赖关系和真实有效窗。稳定治理靠已有写方锁。Consent request 的邀请 TTL 与持久同意的适用期限分开。欠缺可适用的处理授权或合法续期规则时关闭该用途。当前政策及依赖保护条件的生效区间也要在真实使用处校验。保留 T006 的 UNVERIFIED、NEEDS_ADJUSTMENT 和重新确认规则。 |
| 最后一次授权依赖操作、原最终复核、DB 结算 | 最后一次用到当前授权的事实、决策、业务写、审计、队列或回执投影，都按适用期限完成。完成包括原尾部及 G1 最终复核后，允许 PostgreSQL 处理纯完整性和结算。提交过日历截止可合法。若真实 Owner 明文要求实际 COMMIT 卡墙钟，应验证截止后数据库不可能提交才开放对应路径。验证的前置时间样本、普通 timeout 或事后查提交时间不能代替这一保证。当前四份 Authority 及已冻结 Phase 4 合同没有这样的通用条件。 |

数据库用 `clock_timestamp()`。事先只锁不取受保护事实值。PG 事实 Owner 把有效窗置于实际读取语句内部，先算时钟门禁，再进入只执行于通过分支的精确查找，不用在数据已求值后过滤来声称零读取。用真实计划和计数探针证实过期分支不启动事实查找。写入使用同一受权 SQL 或固定 DB 写函数／触发器内的实际 DML 时钟检查，锁后再采样。对原来跨多个语句的受信写保留写入后复核保证已暂写不外露，每个独立授权依赖写在开始时仍在有效窗。当前 receipt SELECT、队列和本地 projection 也走相应逻辑。纯计算在作用域内，异步返回和采用结果前均核对，晚到计算不能产生可用判断。任何本地或真实来源设计若只能做两次相互独立的查询（先时间检查、后排队读事实），该用途保持关闭。以真实 DB clock 和屏障区分进入前、实际读、读后判定前、SQL 等待及写内、外层最终复核与仅延迟结算。 [PostgreSQL 时钟](https://www.postgresql.org/docs/18/functions-datetime.html#FUNCTIONS-DATETIME-CURRENT)

## 3. 现有消费者与数据边界（J03–J05）

| 入口与当前服务位置（Spec Freeze Head） | 最小联合接入 |
| --- | --- |
| Catalog `listCaregiverInterventionOptions` L49–182 | 当前实现只在多候选且结果非空时把正项传给旧布尔 verifier。替换成一次完整集合承诺。先固定 Case 和 A1001 exact Scene/package 版本与有出处的完整 inclusion，锁所有已知的 exact Definition 链（统一排序），在锁后用新 RC 读取，取得实际发布 Owner 的完整映射／受保护缺批准结论，不能以家庭角色看不到行证明无批准。把还需要使用的 exact G1 bindings 按稳定次序嵌套在一个 client 上，所有 required proof/source 条件生效区间重叠后，再计算候选、参与者过滤与最后的 DTO。逐项保护依赖的失效仍使根失败。 |
| Selection/Proposal `executeCaregiverDraft` L493–676 | 完成会话/Case/主线/If-Match、幂等、Goal/源披露及适用 gates，Proposal 验证 exact Selection、同一 proof/artifact、前任、模板和复核日。新作业在同一受保护区间内评估、写原资格审计、最后签发一份 credential、057 内层存储、重读并写 receipt、重复检查同一来源且不重复审计、最终复核。只读取去重后的适用/排除 fact refs，保留 `false`、`0`、UNKNOWN 和 DECLINED，无 refs 时仍保护判定。Proposal 使用自己的当前授权，旧 Selection/目录均非授权票。 |
| Feasibility/Activation `executeCaregiverPlan` L978–1097 | 保留已有 Case/Goal/Formulation/Plan 当前依据及保护事实、状态决策、重新确认和替换约束。062 的记录、Case revision +1、Plan/Intervention/Task、Schedule、Case event、审计、实际 pg-boss 入队、receipt 和最终投影同一作用域内结算。使用既有 digest 排除激活自己造成的 Case revision 一项并仍校验该增量，影响授权的其它变更无豁免。 |
| Replay / GET Plan 与 GET Tasks `projectCaregiverPlan` L869–916，`listCaregiverPlanTasks` L1239–1265 | Replay 在新事务按该请求的会话/授权和锁复核 exact receipt、来源披露、当前证据和必要保护事实，保持原结果状态和幂等。GET 的历史内容从原范围 disclosure 路径独立获得。仅干净前置否定可在同个根产生历史投影。若 GET 在已入保护后遇到可降级的发布或保护事实过期，整笔回滚。只在回滚已知、会话仍合法时，用新的已授权读取事务生成原合同的历史投影。D24 标专业项 NEEDS_REVIEW。D25 可在新的较窄 G1 作用域单独证明 Intervention CURRENT，已过期的保护事实不予投影，Plan 保持 NEEDS_REVIEW。会话失效继续 401，数据库故障或结果未知不能借历史降级掩盖。 |
| T007 `recordCaregiverPlanCheckin` L1281–1371 | 保护当前 ACTIVE exact Plan/Task/Validation/发布、保护事实和 sourceAuthority 验证、既有测试隔离授权、签名、054 Checkin 与审计、幂等回执和最终复核。来源按 exact Case、作者与 subject、用途、披露及适用 Consent，保存 UNKNOWN 与原有历史。当前重放重新授权，普通历史以及 Follow-ups 用原披露门禁。Safety Hold/ResolveRisk 和其工作抑制由现有 Safety/Case 事务负责，保留不依赖当前专业资格的业务，失败仍走各自真实机制。 |

集合 Owner 必须证明范围完整和实时可用集。精确候选按 Definition id/version/hash 和实际 Knowledge id/版本/revision/证据绑定。每个候选为可验证当前精确版本、Owner 经串行化确认无当前批准，或明确无法确认。共享集合完整但候选经确定性过滤时，独立合法项仍可返回。无法证明集合的遗漏、候选发表/替代、错映射或拼接时点时返回适用的 UNAVAILABLE。已知 package 无 inclusion 仍是原 `NO_RELEASED_INTERVENTION`。已批准但因参与者规则排除全部时为 HTTP 200、`NONE_ELIGIBLE / ELIGIBILITY_BLOCKED / []`，底层 preview 必须先实际通过。G1 只证明 exact version／唯一 witness，Schema 不提供整个 Definition→Knowledge 候选空间的互斥关系。来源集合契约还需涵盖 051 可预先安排的未来 `publicationEffectiveFrom`，它可能无需并发写入就在有效窗口变为当前。把下一个实际生效边界纳入集合最终判定与复核。零命令审计。旧 RR consumer 维持原合同，Catalog 在受保护读前明确拒绝 RR。

真实集合和独立事实 Owner 缺少现行接线。先用 016 原窄 ledger 扩展到同一作用域的完整集合和精确单项，测试用受控独立发布、资格、批准及集合版本，生产默认不可用。真实接入要求集合加入／移除、映射竞争、退役和替换共用实际 Owner 的作用域保护，不能靠拿家庭权限查询 Knowledge 库、泛化 RLS 或复制一套专业 Truth。

## 4. 054／057／062 的锁序、写入与结算（J01、J02、J04、J06）

主序列沿当前代码，不合并其它 feature 的锁协议。命令先 Account SHARE、Family、Case、按原入口位置锁成人 profile/幂等，再 Formulation/Evidence、Goal、A1001、按 code 排序的 Definition 链、所需 Consent/Compliance/Participation、精确 Plan 和关联来源。T007 的 Case/profile/幂等/历史及准确来源次序按现行 054。Consent revoke 先 Family 再 profile/Consent chain 和传播，既有 Safety 先 Case 再 Plan→关联 Intervention→Task→Schedule→Job。确定重复锁为本事务已持有的足够模式。存在反向排序或 Owner 原定 try 的边用准确 NOWAIT 或原 Owner 证明无新增等待。事务不升级跨 Family 锁。G1 及独立保护进入后没有新增可等待业务 Owner 边。

| 生产等待边和依据 | 前置、内层及结算处理 |
| --- | --- |
| **私有密钥**。057 L237–246、062 L232–238、054 L254–263 的 definer 同一 key 表 `FOR SHARE`。057 L2–8 明确无 runtime 表权限。离线 retire L28–41 直接更新该行 `accept_until`。没有可共用的 advisory 协议，KEY SHARE 也不能阻止普通字段更新。 | Phase 4 DB Owner 追加正向迁移，给已授权新写入一条固定作用域的 `app.lock_caregiver_protected_write_key` 预锁。限定现实五种写操作、当前 RC、原 Account/Person/Family/Case、已有精确 Plan（适用时）和可信服务实际配置的 key ID。校验上下文和权限再取该行 `FOR SHARE NOWAIT`，另在内部以兼容的 ROW SHARE NOWAIT 处理密钥表关系锁，返回仅限签发所需的截止（明确无截止允许），统一处理缺失/退役/非法，绝不返 key/secret/表行或授予读表权限。该函数只预锁/收紧 deadline，原 HMAC 一次签发，仅三条原 verifier 能写。新验证器仍按原合同核对实际签名与相同 key、等待后及 SQL 后截止。key 冲突原样向根产生可区分的冲突证据，整笔回滚。与已有业务错误相交时保留现有对外优先级，合法重放无需调预锁。 |
| **057/056 Draft**。057 L43–85 的 Account/Person/Family/member/profile、Case、Formulation、A1001、Definition chain。045 L37–47 等 Definition/Case/Goal/owner、前任，056 关联的 exact Plan deferred FK，Proposal 新 resultId 的 `PLAN_VERSION:<id>` advisory。 | 原 profile 和 exact Person/member 在专业区间前保护，Proposal 前读取并保护 Selection/前任、提前从本 DB 分配原 resultId 并以 056 同键预留。签发时钟仍在专业最终复核后。证明设计/生命周期写者共用 Definition chain，父 FK 键和 Proposal/关联唯一性在已锁 Case／受保护链或本事务新行上。保留 SQL eligibility version/hash、真实时钟、原 Plan/模板和 FK 约束。精确在内层 DML 检查已验证会话/事实相关 cutoff，保留写前与写后分类及外层原回执复核。 |
| **062 Feasibility/Activation**。L280–294 Account/person、Case、目标 Plan。L334–397 validation upsert/previous ACTIVE Plan、Intervention、old Schedule、Case 更新。L403–432 Task、new Schedule、Case event、audit、SQL尾部。现有 Plan 投影和 validation SQL reader 只是读。 | 复用 actual Case 写方串行化（含 Safety、Consent 传播、#358 如已合入）。证明 exact target Plan、validation、相关 ACTIVE Plan、chosen Intervention 和旧 SCHEDULED rows 的锁/独占，若实际语句会升级或出现独立写方，按原顺序用本次同一个 Phase 4 DB Owner 固定作用域的 exact 预锁补到所需模式。existing gate 的旧状态语义和分支沿用。历史投影不拿写入权限。内部固定的授权依赖写按 session/proof 和签名时钟检查。 |
| **054 Feedback**。L91–147 reader 已为账户绑定、Family/profile、Case、Plan/link/Intervention 加锁，L448–614 writer 另触及精确 Task、Formulation、Goal、A1001/Definition、validation、可复用 Checkin 及来源 Evidence/guardian。 | 域服务已有 Evidence SHARE/Consent 披露。先按 exact source refs 保护相同读写集合，锁后确认匹配及现行 scope。已知 054 写方同 Case 排序的 Task/来源均验证无新增等待，追踪可能独立的源纠错和跨版本 Checkin 引用。可在既有 Case/key/source 预锁完成后按 SQL 原序执行，L615–638 的实写前后期限检查保留。 |
| **Audit、receipt/幂等**。001 L205–237 audit 的 Account/Family FK 与幂等 Account FK、canonical unique，002 Case event 的 Case FK。 | 原 exact advisory 先 `lockIdempotentCommandInTransaction`／`peek...`，保留 hash、规范化和 request mismatch/replay。已锁 Account/Family/Case，审核 UUID 新行和唯一范围。在 016 既有 Eligibility audit INSERT 和 Phase 4 新作业原 receipt INSERT 处，将 DB clock 限定联结到同一实际 INSERT。沿用现有列、RLS、序列化、键和回执。Phase 4 仅用锁/peek 后的本地固定 INSERT，避免更改共享幂等 Owner。影响当前结果的读也在保护内。 |
| **Queue 与 deferred**。现有 `enqueueCaregiverFollowup` 在同一 Drizzle client 做 version/queue metadata SELECT 和实际专用分区 INSERT。052 L435–457 的 q_fkey/dlq_fkey 延迟、exclusive singleton unique。054 L757–789 Case→Plan/link→Intervention→Task→Schedule。062 L442–465 核对精确 job payload/key/due/state 与当前 XID。056 exact Plan FK 可延迟。 | 复用 PgBoss producer 及原 job payload，正常新激活的 Task/Schedule 是自己新行，Case/Plan/link 已锁或按写方证明 immutable，singleton 对同 Schedule/Revision 的写先走同一 Case fence。先检查精确 queue 元数据锁和授权写方，必要时由同一 Owner 仅预锁固定 caregiver-followup 队列配置 FK 父行及相关目标关系模式。无 dead-letter 走 052 的 NULL 约束。正常 062 激活在原私有 validation 行持久化一个仅用于该次入队的 `activation_use_until`，由签名 payload 中已核验的 session 和实际业务使用期限最小值写入。原 054 BEFORE INSERT guard 对真实同事务激活、精确 Schedule/Plan/Validation 和当前 XID 读取该固定截止（与 062 当前 activation 的新确认及新建 Schedule 核对），在所有锁及状态检查后用 DB clock 检查实际入队。无有效 deadline 的新激活拒绝。该值不用作以后重放或补发的凭据，历史和纯 052 fixture 不受挂靠。无 app GUC 能取消检查、无新增 job 字段、无直接队列写接口。用实际 constraint 查询和双事务证明 062/052/056 尾部只是完整性。若 FK 需等待，预锁或在适用 Owner 的最终复核前对这些准确约束运行 `SET CONSTRAINTS … IMMEDIATE`，仍需证实无新增业务等待。保留延迟约束提交时失败和纯收尾越期的对照。 |

本计划的 NOWAIT 针对真实 Owner 竞争，普通正数 `lock_timeout` 仍会等待（0 禁用），它不是排序或硬提交保证。正向若遇维护 DDL 等关系锁，必须在进入保护前取得所需兼容模式或证明该 SQL 在数据库拿到锁后仍按实际时钟拒绝，不能把 PostgreSQL 的行级 NOWAIT 当关系级 NOWAIT。用锁观测对每个真实业务边给出来源。
[PostgreSQL 行锁](https://www.postgresql.org/docs/18/explicit-locking.html#LOCKING-ROWS) · [NOWAIT 作用域](https://www.postgresql.org/docs/18/sql-select.html#SQL-FOR-UPDATE-SHARE) · [SET CONSTRAINTS](https://www.postgresql.org/docs/18/sql-set-constraints.html)

`intervention-protected-binding.ts`（Blob `96b2d3b58d4548b487fe42827ef9183a5c7ed545`）保留为 016 精确 pin。001 L335–406、472–483 的 FORCE RLS 与既有 SELECT/UPDATE 范围支持同身份的 Person/Family/member 行锁，018 的账户自读限 SELF_IDENTITY，G1 验证 ACTIVE。Phase 4 已持 Family 和 Account 时复用，Person/member 用 NOWAIT 且精确单行、Account↔Person 仍一致。身份绑定真实写方先 Person→Family→member，不能以阻塞锁反向拿 Person。Family 解析按唯一管理主体判断，不能通过扩大 peer membership 的读取规避。原 RLS、Purpose 和写方合同不扩大。

## 5. 文件与准入（J06）

| 单一 manifest 的 feature | 当前生产差异和后续目标 |
| --- | --- |
| `016-psychological-behavioral-intervention-contract-authority-reconciliation` | `apps/server/api/src/services/intervention-professional-authority.ts`、`apps/server/api/src/services/intervention-eligibility.ts`、`packages/domain/src/intervention-eligibility.ts`、`packages/domain/src/intervention-protected-binding.ts` 四个候选路径。shared eligibility 按 016 单绑。后两者只核对需保存的原 delta 和精确 pin。 |
| `phase4-caregiver-action-plan` | `apps/server/api/src/services/caregiver-action-plan.ts`、`apps/server/api/src/routes/caregiver-action-plan.ts` 已准入。拟新增 `db/migrations/074_phase4_caregiver_protected_write_locks.sql` 是唯一已证明的新生产路径。既有 054／057／062 等历史 SQL checksum 原样，复用 052/053/056/072、共享事务和同 client pg-boss。原 schemas/DTO/OpenAPI 不因接线改变。 |

当前 Main 对拟议 074 没有 EXACT/PREFIX 匹配，073 相邻规则只覆盖 #351 的 Review 路径。三条实际写入的密钥、时间和队列边已证明需 Phase 4 DB Owner 追加 SQL，现有文件权限无法完成。由 Phase 4 DB Owner/产品经理与 migration coordinator 在同一协调窗口确认精确文件名、序号及对象，按 #330 Mode B **先**由 Owner 合并最小精确 Registry 准入并核对 Main 六项门禁。此依赖需要独立 PR，因为 Registry 变更必须先于实际 production change/manifest 生效，不能装入 #320 让自身授权。沿 #320 放置 SQL、消费者、测试及唯一 `.specify/change-bindings/intervention-fact-read-scope.json` 两个 `featureBindings`，每条真实生产差异唯一绑定。若 074 已被占用，先更新实际精确路径与受影响审计，再取得对应准入，无通配规则。依赖完成后复查分支与授权。 [#330 规则](https://github.com/pyxm1618/xiaoshuyin/pull/330)

[#358](https://github.com/pyxm1618/xiaoshuyin/pull/358) 的 Draft `6317b241a2e10d77c53b2bceb02234dadc437bd2` 与 Phase 4 service/route 和 Feedback 测试重叠，还引入 073 Review 竞争写方。本方案以当前 Main 无 073 生产迁移为基线。两条真实 PR 的 Owner 协调同文件先后，交接/合并窗口刷新实际 Head 与 073 writer graph，重跑受影响验证。保留 #358 原功能/路径准入。另有 [旧 Draft #239](https://github.com/pyxm1618/xiaoshuyin/pull/239) 涉及历史 054 路径，比较时按当前 Main 的实际 054 校验和与已交付合同，任何变动需 Owner 协调。联合方案不依赖两条新功能先合并。

## 6. 实证与交付门禁

隔离 PostgreSQL 18.6／pgvector 0.8.2、Node 26.7、Drizzle 0.45.4、pg 8.23.1 在精确 Spec Freeze Head 应用实际 70 条迁移，已核对普通 `xiaoshuyin_app` 非 BYPASS，三个现行验证器可执行且私有 key 表无 SELECT。对已安装的精确 key 试行 custody 竞争，NOWAIT 返回 55P03。实际目录证明 062 constraint trigger 及 052 queue FK 初始延期。模拟 COMMIT 回执丢失的独立保护探针持锁观察到真实写方等待，在服务端查得 committed 且晚于使用期限才解除独立保护，另测实际写入边界超期导致 aborted、0 行。探针数据是机制性证据。原 5 个相关套件 82/82 通过，含 #354 G1 32、原 G2 42、057 trusted commit 4、062 storage 4，旧 G2 包含本 Spec 已取代的“只有无期限才可提交”断言。新联合 JA 的正向和 55 恢复尚无实现证据。探针输出 SHA-256 `7c23dee90702b0f44f0d8af97e21e0cb6711770c674c95df941f0b2bb8de55aa`，基线 Vitest `6db0420019dd559fb37a25b368804bdf4e6d4f2e28b815801f4166e05e170afe`。正式候选用 repo/CI 的固定版本和实际日志。

- Technical Implementation 走联合 Tasks 与 Checklist。Phase 4 DB 精确路径准入和 Owner 开发授权完成后，由原唯一 Development AI 在原 PR 实施，保持原 55 条真实业务正负及期限定点。最终核对完整 canonical verify-all、正式六项检查、fresh/upgrade/replay、请求无枚举与真实业务原子性，独立 Audit 2 绑定准确候选与测试树，Owner 决定是否合并。
- Real Source Integration 由 D6/016/017 与实际 Source Owner 核对真实来源入口和完整映射。生产 063 普通入口只写 CANDIDATE，017 `resolveCurrentInterventionDefinition` 默认只发布关联已存在的 exact CURRENT。隔离测试沿用已保留 CURRENT 的测试 fixture 并走真实 051 发布，实际新资产若不能走获准保留 lineage，需该 Owner 核对候选晋升缺口及准入。实际 Qualification/Approval/集合及 Goal/Case 事实、撤回和未知提交确认另验。
- Professional Approval 仍需确切 artifact/version/source/scope 的真实专业批准及 Reviewer/qualification。原专业材料可以按原意作为来源。Production Release 还须真实已发布纳入、必要 Scene/data/Consent/Compliance/Legal 与上线门禁，两项均无新增通过证据。它们不限制隔离技术验证。采用已经发布有效且覆盖实际用途的来源和依据。
