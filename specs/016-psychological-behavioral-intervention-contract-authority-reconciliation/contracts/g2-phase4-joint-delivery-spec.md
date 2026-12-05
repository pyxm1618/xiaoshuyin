# Slice 16 G2 / Phase 4 联合接入增量 Spec

日期 2026-12-05。阶段为 Specify、Clarify 与 Spec Freeze。产品经理已确定沿原 Draft #320 联合交付，保留一条实施工作线。此文件冻结受影响的期限、事务和消费者要求。Plan、Checklist、Tasks、Audit 1、Planning Freeze、开发授权和最终验收各按 #330 进入对应阶段。

## 1. 冻结范围和依据

原 016 Spec、原 G2 补充 Spec 与本增量共同约束联合交付。本增量收敛 G2-S02–S04、S06 及 AS05/AS07 中的时间语义和消费者边界，继承其余要求及验收。原 016、Phase 4 和 G2 的已冻结工件以原 Blob 继承。G2 Plan §5 的“一律仅无期限才可正常提交”和 §6–7 的“Phase 4 生产文件不在 #320”属于本次受影响规划，交 Planning AI 2 按以下要求增量收敛。

| 输入 | 已核对身份 |
|---|---|
| 当前 Main / 原 #320 候选 | `2c0265b36798fd2c99fe606d7fed71f5c078188f` / `8286dfea22fe6233e8ea9a6249140629f969d61f` |
| 四份 Authority，依次为总产品、总体技术、V1 产品、V1 技术 | `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` / `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` / `139cbe39153fcc5303b46a9d0f2b77e37a547030` / `f84ed89710bf040500f520e5b6e82362c2cd5a26` |
| 原 016 Spec、Plan、Checklist、Tasks | `5bc22645af2008d6f774e39f57bae391fa2543c7` / `41300acbce1fd973d478348185f5d8860f4da841` / `f35f31b93758eeb98a2c53cbae1dcdc1f5b6f837` / `76805596e6a3dff389317207d8e4c14040127698` |
| 原 G2 Spec、Plan、Checklist、Tasks | `fbe8ca14193ab579f003247746d1438f4f4e0d6a` / `4a19709d00c45a92b99d4ecb072d21012e02a25c` / `080c0550c47e1de5ffedfcb29f012b41ec210c5a` / `b94d73f0e7366c5877602f5e914c5a52e552968d` |
| Phase 4 Spec、Plan、Checklist、Tasks | `6959a42d6fd20070435ef0d7203e578b08ac288f` / `19a357a19d215f62867927196e9beb4738c1f3df` / `63c2bb4ae1608662820d50f9c084f8bd86270ea1` / `c87be33fe3184b43c23020f7739ec3e924b75406` |
| Phase 4 trusted-commit、feedback、Consent serialization 合同 | `a220364b8766c6afe4ca996f105114c7795be290` / `5c9003ea3ee48c3536d6c53c9072892ede1e2523` / `1b84b6c60233d0a28d75ec3354cd75cff9c44e29` |
| Main Ownership Registry / G1 交付 | `f4e3ee0a2d6e4774ce6c22c54959c0780ecb82d1` / #354 `f7f8f6aba64425eb30292d814958bfec934f2dc2` |

上游裁决为总产品 §25、§31A，总体技术 §13、§19A，V1 产品 §2.7A、§18、§19A.2、V1-C20/C35/C37 及 Case E/G/I，V1 技术 §9、§12.8、§29.2、§29.5、§32.9A。沿用既有 016 T1603–T1607、T1609/T1610、D6 IPU-T05/T08，以及 Phase 4 T001、T004/T005、T006 和 T007 有界反馈要求。采用现有专业资产、规则、命令、历史与存储。依据包括 [原读保护审计发现](https://github.com/pyxm1618/xiaoshuyin/pull/320#issuecomment-7346449029)、[原 G2 Spec Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/320#issuecomment-7432421791)、[原 G2 Planning Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/320#issuecomment-7433026637)、[#350 G1 批准范围](https://github.com/pyxm1618/xiaoshuyin/pull/350#issuecomment-7417773418) 和 [#354 独立 Audit 2](https://github.com/pyxm1618/xiaoshuyin/pull/354#issuecomment-7430802995)。

## 2. J01 期限与提交的裁决

总产品和总体技术要求适用期内的精确专业批准及撤回治理。V1 产品要求正式 Plan 只使用当前已批准发布的干预，并立即停止已生效撤回所覆盖的后续处理。V1 技术 §12.8 要求实时业务门禁，§29.2 要求激活与写入、审计及入队的同事务原子性，并在提交成功后才对外表示生效。上述条款未要求所有授权凭据的墙钟有效期持续到 PostgreSQL 实际 COMMIT。其他用途明文规定的提交条件，例如身份绑定尝试的结束条件，按其自身合同执行。

Phase 4 原 trusted-commit 分别规定签名前复核，等待与内层写入后的期限检查，事务回调返回前的资格／发布／回执和凭据期限复核，以及提交一次并仅在成功后返回。它同时要求本地撤回和密钥退役按实际锁顺序串行化，并要求真实发布 Owner 证明在受保护写入处有效且撤回可排序。从这些要求进一步推导“只要任一期限有限，一律拒绝普通提交”是原 G2 Plan 的保守技术限制。本次收敛以实际授权依赖操作作为各期限的判定边界，保留撤回保护到外层事务完成。 [trusted-commit §4、TC08–TC10](../../phase4-caregiver-action-plan/contracts/caregiver-draft-trusted-commit.md#4-transaction-freshness-and-revocation-rules)

| 期限或状态 | 必须生效的边界 |
|---|---|
| 专业资格、独立批准及 Staff 的范围与日期 | 最早适用时点届满前，完成实际受保护事实读取、当前资格判断与依赖该结果的业务操作。核验独立来源、明确范围、已知起止与有效状态。适用的时间窗口保持起点含、终点不含。资格与批准仍独立于 Staff 任命和内部发布。 |
| 专业发布、退役或替代、撤销、依赖失效 | 现行精确版本和唯一持久证据经 G1 验证。内部发布、Staff 及独立来源的可撤回状态保护覆盖同一事务直到实际提交或回滚。撤回先完成则不得使用。使用已按所属 Owner 协议取得保护时，撤回须依此串行化。版本、证明或 Staff 的日历到期仍按上行检查。 |
| 用户会话 | 使用原会话的已验证 Account／Person、epoch 和 exp。现有 Account 锁下复核状态、epoch 与数据库时间，保留等待后的检查、所需读写和原回调最终检查。目录返回当前资格时也须证明此次受保护操作所用会话仍有效。重登采用新的授权尝试，旧会话不能继承新的 epoch。 |
| 受信写入短期签名凭据及密钥 | 保留已冻结的操作、事务、身份、请求、目的与密钥绑定；签发时限最多 30 秒，受原会话、适用的 Owner 期限及发行／验证协议中密钥截止约束。保留实际 SQL 验证、等待后及写入后检查，以及 Draft 回调末尾等原定复核。密钥退役仍与命令按锁排序。该资格用于受信写入，普通读取和回执重放无须持有旧凭据。 |
| Consent、Compliance、Participation 和其他实际 Owner | 只使用现行版本、精确 purpose／scope 和适用于该操作的实际有效期。按现有 Owner 锁及撤回传播处理。已生效撤回立即阻断后续适用操作，缺规则或无法验证时关闭对应路径。请求邀请期限、已存同意期限、政策版本及专业有效期各自解释。 |
| 最后一次授权依赖操作、COMMIT 和响应 | 保留实际使用时检查及原合同规定的最后复核。完成之后，外层可以进行不再依赖当前授权的事务收尾。成功仅在确知 COMMIT 后对外可见。新增的授权依赖工作，即使由延迟约束或提交阶段执行，也必须受其 Owner 对应期限和保护约束。 |

若实际 Owner 的适用合同另行要求硬性墙钟截止覆盖**实际提交**，只有该 Owner 提供并验证了在截止后无法提交的机制，方可打开该路径。已查 Authority 和本次 Phase 4 冻结合同没有这项通用要求。回调末尾 SQL 检查、普通 timeout、延迟触发器中的前置时间样本和事后提交时间，均不足以证明硬截止。缺少保证的真实来源保持不可用，不改写其撤回或到期语义。

## 3. J02 受保护事务及完成条件

1. 由现有 Phase 4 命令／查询根拥有已认证的 READ COMMITTED 事务，并把唯一已取出的 `PoolClient` 传给 016。继续使用真实 `SELF_IDENTITY` 到 `FAMILY_MANAGEMENT` 上下文和既有授权。先完成该入口所需的 Session、Family、Case、Formulation／Evidence、Goal、Scene／Definition、Participation、Consent、Compliance、Safety、Plan 及幂等／可信写入锁。G1 保持原两次 RC SQL、同连接、try/NOWAIT 和期限保护。调用期间只进入已保护或经 Owner 证明无需新增等待边的本地操作。借出的 client、G1 和独立来源的私有保护作用域都绑定本次物理事务，不能作跨事务凭据。
2. 界定每次实际使用的最早适用期限。以所属 Owner 可验证的时间为准。对本地数据库时间用 `clock_timestamp()`，并在真正的受保护读取与写入的执行边界实施检查。独立的预检查加一次可能延后的查询无法为读取时间提供保证。读取、纯计算结果、必要写入、审计及回执只在各自授权仍有效时使用或形成。原本应在写入后或回调退出前执行的复核继续执行，回调中所有可能等待的授权依赖工作都要计入。无事实引用仍检查最终判断，适用／排除事实只读取去重后的精确 refs，保留 `false`、`0` 和原 UNKNOWN／DECLINED 等语义。
3. 完成最后一次授权依赖读取、判断、写入或结果投影，再完成原定最终复核。此后只执行实际事务收尾及纯完整性工作。前置时间样本后若还有依赖授权的业务动作，必须在动作处有实证的 Owner 检查。现有 062 延迟约束只核对同事务精确任务入队。凡权限撤回或状态变更仍可能与结果相冲突，相应的本地锁及独立 Owner 保护须实际持续至 PostgreSQL 确认提交或回滚。继续持有保护用于保持状态排序，各有效期仍在适用的读写处生效。常规根可通过等待现有 Drizzle 事务结算来管理保护。连接异常且结果不明时需要同库锁生命周期或 Owner 可验证的结算确认能力；仅以客户端异常释放独立保护不构成证明。
4. 拒绝、冲突、期限失效和授权依赖操作失败时，事务根负责编排整笔回滚，亦负责既有非枚举错误映射。未知提交结果只按未知处理，使用新会话下的授权及既有幂等证据核查持久状态。提交成功后返回已经完成、按原合同准许的响应。需要再做一次当前授权读取或披露时，该操作使用自己的有效权限。业务结果、早期夹具和回执均不能授予后续命令权限。

**可行性观察。** 使用隔离 PostgreSQL 18.7、项目已安装的 Drizzle 0.45.4 与 pg 8.23.1，开启测试实例 `track_commit_timestamp`，使用真实数据库提交记录测量。一次在 Drizzle 回调后、发送 COMMIT 前跨过样本期限，源记录写入者一直被数据库行锁阻塞，提交后才完成。另一次在 COMMIT 内的延迟完整性触发器跨过期限，检查时刻仍早于期限。第三次在期限后执行受权写入，得到指定的数据库拒绝，先前暂写也全部回滚。样本中两次提交分别比期限晚 24 ms 和 353 ms。只据此确认事务与时间机制，应用、RLS、真实 Owner、55 项及 Audit 2 验收另需正式证据。原始 JSON SHA-256 为 `868c27af42016a9172d6dd22fcae40d6eb470640d046868c2912edbac08b10dd`。 [PostgreSQL 18 数据库时钟](https://www.postgresql.org/docs/18/functions-datetime.html#FUNCTIONS-DATETIME-CURRENT) · [历史提交时间](https://www.postgresql.org/docs/18/functions-info.html#FUNCTIONS-COMMIT-TIMESTAMP) · [期限参数](https://www.postgresql.org/docs/18/runtime-config-client.html#GUC-TRANSACTION-TIMEOUT)

## 4. J03–J05 消费者范围

| 入口 | 需要本次专业保护的工作与边界 |
|---|---|
| J03 Catalog | 要给出当前可选项时，从实际发布 Owner 取得覆盖完整候选范围以及精确可返回集合的同一受保护结论。配合每个使用的精确 Definition/version/hash、Scene/package、独立证明和 G1，序列化集合增删、版本替代和退役；相同集合内的保护区间必须重叠。已确认为无批准的候选可以排除；未经证明的遗漏或拼接时点无法支持可用集合。保留独立候选、参与者过滤、无命中／不可核验的现有响应，预览保持零命令审计。 |
| J04 Selection / Proposal | 每个新命令按精确选择、Goal、Formulation、Case、来源和所属目的取得当前资格。Selection 的历史记录可作来源，Proposal 仍需验证自身当次依据。保持 057 受信写入、版本／前任和模板约束、审计、回执、最终期限复核和现有幂等结果。在原事务内关闭部分成功。 |
| J04 Feasibility / Activation | 取得当前精确 Plan、选择的发布、当前资格与现有 Goal 保护条件事实。保留可行性的原业务状态及确认门禁。依据变更要重新确认，激活自己明确造成的 Case revision 前进继续按原合同核对。激活、Case／Plan／Task、Follow-up、062 校验、pg-boss 入队、审计、回执和最终复核保持原子。 |
| J05 当前重放和投影 | 现有合同要求当前授权的 Selection／Proposal、Feasibility／Activation 和 T007 执行反馈重放，按新事务重新证明同一精确依据和当前权限，再披露原回执，禁止重复写入。GET Plan／Tasks 的当前资格、可行性和当前执行依据仅在其适用保护内呈现，缺证按原不可用／`NEEDS_REVIEW` 语义处理。仅清洁的前置否定可进入现有历史投影。已进入联合作用域后的失败走 J02 事务根。 |
| J05 历史及独立业务 | 精确 Plan／Task／Checkin／Follow-up 历史依照既有身份、Case、作者、来源和当前披露许可读取。当前专业资格失效只能影响依赖它的当前资格、执行或投影。历史保留原内容、版本和 provenance。独立的输入解析、已授权的普通历史读取、原 Safety Hold 及其工作抑制继续使用各自门禁。T007 的普通反馈写入继续消费现行 Active Plan、发布、保护事实、来源及会话保证，保留原不可用边界和明确隔离的测试验证；其原历史读取无需重新取得用于激活的专业授权。 |

## 5. J06 有限 Ownership 和文件收敛

| Owner | 本次范围 |
|---|---|
| 016 | 原 #320 writer 收口 `apps/server/api/src/services/intervention-professional-authority.ts`、共享的 `apps/server/api/src/services/intervention-eligibility.ts` 受保护接口，以及既有 016 domain 变更。明确纳入候选已改的 `packages/domain/src/intervention-protected-binding.ts`，候选 Blob 为 `96b2d3b58d4548b487fe42827ef9183a5c7ed545`。Registry 的 `packages/domain/src/intervention-` 前缀已覆盖，但原 G2 Plan §7 文件列举未纳入此文件。其用途仅限现有 RLS 下精确 Person／Family／membership 的同事务权限 pin 与重新授权，`NOWAIT`、同一身份、单一匹配及缺证拒绝；Account／Staff 有效性仍由现有 Owner 决定。旧范围偏差在本增量显式收敛，待 Plan/Audit 1 核实实际实现、角色和写方排序。 |
| `phase4-caregiver-action-plan` | `apps/server/api/src/services/caregiver-action-plan.ts` 的消费者事务根和必要的 `apps/server/api/src/routes/caregiver-action-plan.ts` 内部会话接线，保留现有 HTTP、DTO、OpenAPI 和历史合同。复用 057／062／054、队列及现有 Plan/Feedback 所有者机制。#351 的 073 Review Open/Read 沿其已冻结的工作线。 |
| 017、D6 T011 及实际来源 Owner | 复用已合入的 G1。D6 负责实际批准和独立资格来源，以及精确发布与集合对应的证据和使用／撤回合同。Scene 和数据 Owner 提供实际范围及适用的 Consent、Compliance、年龄、事实和法律依据。隔离授权用于验证技术机制，真实来源接入、专业批准和生产发布各有自己的门禁。 |

联合候选沿原 #320 单一工作线。现行最长匹配 Registry 已覆盖上述实施路径。现有单一 change-binding manifest 可以按 016 与 Phase 4 两个 `featureBindings` 记录各自实际变更，每条生产路径只绑定一次。当前冻结只新增本文件。规划及开发阶段按实际差异核验绑定，沿用 #330 及 Owner 开发授权。

当前时间裁决可沿用 `withDrizzleIdentityTransaction` 及其真实 COMMIT／ROLLBACK 结算合同。若实际不可复用，`apps/server/api/src/db/drizzle-tx.ts` 的现有 Owner 为 009／010／012，`apps/server/api/src/db/tx.ts` 为 001／017。记录具体缺失能力与所需最小依赖，由原 Owner 准入。已知具体待核点是 057／062／054 受信写入内部取得的私有密钥行 `FOR SHARE` 等等待边。普通 app 角色无密钥表读取权。优先用现有写方协议证明保护开始前锁已持有，或该路径具有可证明的无新增等待边保证。若证明不了，由 Phase 4 DB Owner 提出最小受控的密钥行预锁／不等待入口，只限同一事务中真实命令使用的 key，返回最少状态，沿用原权限和时限；按实际需要审查正向迁移与精确路径准入。既有迁移保持原历史 Blob。

## 6. J07 有限窗口与 rollback-only 验证的安全边界

候选公开导出的 `ProtectedInterventionUseAttempt` 构造器和 `createProtectedInterventionUseAttempt` 可接受 `requireUnbounded=false`。候选在该模式中可以执行本地回调，最后靠抛出应用异常阻止成功。现有接口无法从运行时保证调用者拥有物理事务并总将拒绝传播到提交根。此实现问题必须在联合候选关闭。

所有生产入口遵同一有效期和事务结算合同。生产导出、对象构造、请求、配置及测试模式均不得提供选择 rollback-only、跳过期限或降低结算保证的能力。尝试和保护作用域从持有实际事务的可信根产生，私有且单次，与实际 client 和物理事务绑定，结算后失效。处置保护开始后的失败必须由根保证整笔回滚，包括下层消化拒绝的情况。若用测试专用探针，rollback-only 条件由 `tests/` 下实际拥有外层事务的探针机制强制，使用真实生产门禁并对数据库结果作断言。只证明最终回滚而无法定位触发的有效期检查，不能作为期限验收。

## 7. 增量验收与交接

| 验收 | 可观察条件 |
|---|---|
| JA01（J01/J02） | 同一物理 RC 事务和 client，真实 app 角色，实际 Owner 检查与 G1。分别覆盖专业资格、批准、内部版本／Staff、会话、签名／密钥及实际 Consent／Compliance 等适用边界。保留严格截止、等待后、实际读取前／读取时、判断、内层写入和外层最后复核。到期前成功的有限合法命令须真实提交。强制最后复核前到期则整笔失败，持久作用为零。 |
| JA02（J01/J02） | 在所有授权依赖工作和最终复核完毕后延后 COMMIT，示证没有后续授权依赖动作，且合法状态保护仍覆盖数据库结算。提前撤回得到零受保护事实调用和零正向写入；使用先取得保护则真实写方等待。原读越权审计、G1 锁冲突、连接故障或 COMMIT 失败／未知及幂等恢复保持覆盖。若某路径真有硬提交期限，另验证越过期限的实际提交无法成功。 |
| JA03（J03） | 正常 test-only Owner 下保持单项、两项各自获批、第二项无批准、轮换证明、撤回、退役、过期及参与者过滤的原目录行为。证明完整集合、同一受保护时段与精确项间关系。保持 RR 拒绝、未知不可用与零预览审计。 |
| JA04（J04） | 原 Select／Proposal、Feasibility／Activation 正例完成实际 SQL。保留 Consent、Safety、签名密钥、来源纠错、期限、重试和保护条件的原顺序和失败断言。精确验证一次写入、回执和同事务队列，失败时 Plan／Task／审计／回执／Schedule／Job 全部回滚。 |
| JA05（J05） | 真实当前重放失效、合法精确历史、来源撤回后的非枚举、重新登录和 T007 反馈／Safety 正反例。历史读取使用实际现行披露权限。到期只作用于依赖该证明的当前业务，Safety 使用其自身权限与事务。 |
| JA06（J06/J07） | 实际消耗已授权文件并验证最长匹配、单一 manifest 两个 feature 的精确绑定。真实 app 角色验证 Person／Family／membership pin、写方顺序和无多余等待边。以静态生产导出／导入检查和运行时测试证明任意调用者无法选择有限 rollback-only 旁路，拒绝或过期后的暂写与回执均无法提交，持有保护的旧尝试不能跨 client／事务复用。 |
| JA07（原 G2 AS01–08、Phase 4 T004–T007） | 保留真实正例及现有负例。候选官方制品中的 29 个 `digital-use-canonical-no-model` 与 26 个 `phase4-caregiver-execution-feedback` 同名用例均恢复原业务断言，含原 500 用例对应的 200 空目录。以合法隔离的实际发布证据、普通 app 角色和独立受控 Owner 在正常入口验证，禁止删除、跳过或批量降低断言。关键词到期用例必须到达原应验证的拒绝位置。新候选 canonical `verify-all`、正式六项检查及独立 Audit 2 全部有效后，由 Owner 决定合并。 |

本次读取的 [正式 Integration 日志](https://github.com/pyxm1618/xiaoshuyin/actions/runs/47494812721/job/145595603652) 与 [候选制品](https://github.com/pyxm1618/xiaoshuyin/actions/runs/47494812721/artifacts/15922662420) 绑定 `8286dfea`，共 55 个实际失败。原 G1 和历史 Phase 4 的覆盖可按精确范围继承。隔离探针支持期限裁决与机制可行性，联合实现尚未获得正式验收，真实来源、专业批准和发布暂无新的通过证据。

**交 Planning AI 2。** 在原 PR 读回本增量、原 016/G2 与 Phase 4 精确输入。仅收敛 J01–J07 对应的 Plan、Checklist、Tasks、Analyze、Audit 1 和 Planning Freeze。优先核验有限窗口实际读取与 SQL 内定时检查、062 等收尾操作的权限性质、054／057／062 私有密钥与行锁、同 client 的集合与写入作用域、应用拒绝的事务根回滚、以及两个 feature 的实际文件清单。给 JA01–JA07 各自映射可执行的证据，之后申请 Owner 开发授权。当前无待裁决的产品语义冲突。尚待证明或取得归属的最小工程依赖，应点名 Owner 和受影响入口，按有效的原门禁推进。
