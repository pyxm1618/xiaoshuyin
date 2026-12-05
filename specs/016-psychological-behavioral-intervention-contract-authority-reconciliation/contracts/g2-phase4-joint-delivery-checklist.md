# Slice 16 G2 / Phase 4 联合交付增量 Checklist

此表复核 [冻结 Spec](g2-phase4-joint-delivery-spec.md)、[Plan](g2-phase4-joint-delivery-plan.md) 和 [Tasks](g2-phase4-joint-delivery-tasks.md)。各条是 Planning AI 2 核查和后续验收条件。正式 Gate 以 #320 评论记录的精确 Blobs 及状态为准。

| ID | 已核对的规划或证据 | Development / Audit 2 要看 |
| --- | --- | --- |
| JA01 / J01–02 / G2-AS05 | 实际 Phase4 SQL 的签前、等待后、内层、SQL 后、回执与外层各关口已指明。会话、独立 Q/A、G1/Staff、key/签名、Goal 数据以及适用 Consent/Compliance 独立计时。 | 合法有限命令提交。每个目标期限单独跨线，分别验证实际读取 SQL 的零读取、读后到期、写前/写内/写后及外层。到期前后的可观察标记、原 SQLSTATE、空持久增量。 |
| JA02 / J01–02 / G2-AS02–05 | J01 允许最终使用后纯结算。现行 pg/Drizzle、052/056/062 独立结算依据和模拟 unknown 的机制证据已核对。旧点检查后存在真实越权读窗口。 | writer-first 零 facts/写，reader-first 观测真正写方等待到物理提交或回滚，后续真实请求拒绝。分别看 SQL 错、触发器/延迟约束失败、连接终止、回执丢失的 committed 与 aborted、状态不明不释放独立保护。完整恢复使用新授权和原幂等。 |
| JA03 / J03 / G2-AS01/06/07 | 当前布尔 verifier 的候选丢失、单项 072 语义与家庭 RLS 已审视。单一 scope 完整 Owner 包含未来生效边。各 exact G1 重叠。 | 单项、两项各自持久发布、第二项确无批准、未知、多 proof、轮换、包版本、退役/撤回/到期和未来定时生效。普通 app 角色、实际 Phase4 scope、零命令 audit、RR 先拒绝。 |
| JA04 / J04 / G2-AS04/05/07 | 真实 057、062、054 正向路径和已识别等待边有 plan。 | Select/Proposal、Feasibility/Activation 的前置或后置故障时看实际原代码边界。双顺序和精确锁模式。真实写入、一次 receipt 和同事务 enqueue，作用全回滚。 |
| JA05 / J05 / G2-AS07 | 历史和现行依据的授权边界已核对。D24/D25 的已知回滚后读取可以保持原披露结果。 | 新会话/原权限的 replay，失效、历史身份/来源、逐条件、跨 Family 非枚举、旧 Plan 保留。真实 T007、独立 Safety 路径使用已有权限和原断言，保持 D24/D25/D29 的不同现行状态与错误。 |
| JA06 / J06–07 / G2-AS04/05/08 | 已确认 4 条 016 路径和 2 条 Phase 4 TS 受最长匹配支配。计划中的 074 尚未准入。精确 binding 文件在范围内。 | actual Main grant、同一 manifest 两 owner、全生产 import/exports 扫描、普通 role FORCE RLS 和 exact pins。拒绝/到期/异常被捕获仍回滚，跨 client、同连接新 XID、结算后 stale Attempt 全拒。真实关系与行锁、签名 key/调用者边界，代码内无可选生产旁路。 |
| JA07 / G2-AS01–08 | 29+26 已逐项对账。现行 G1 和原 016 证据可继承，旧 mock 的点授权正向不能作联合验收。 | 55 原用例保留身份和原业务行，普通 app + 真实 051/G1 + 独立 Owner，全部真正到达原业务成功或拒绝点。正式 canonical verify-all、6 项实际正式检查和 Audit 2。 |

### 精确验收范围

- AS01 保留 Definition id/数字版本/hash 与 Knowledge semver/版本/revision/hash 的区分，验证唯一完整 Owner 映射与唯一持久 evidence。逐项改变 proof/artifact、Reviewer Account/Person/assignment、资格、source/semantic、scope、Scene、时间和冲突成员，观察零事实调用和有效正例。
- AS02 分别中断独立 Qualification 和 Approval，覆盖 point/TTL/signature 无保护、异常、来源撤回或错绑定。G1 仍应允许自己的合法内部 witness，但整组门禁关闭。
- AS03 使用真实数据库 writer 来核对退役/替代/依赖失效、Staff/Account 变更与当前请求的先后，测试独立 Q/A 撤回依其受控 Owner 排序。既有 072、旧 RR 合同和角色无回归。
- AS04/06 保留会话、actor/Family/Case/版本、Consent/Compliance/Participation/Safety 和原 #320 撤回到实际读的否定。确切去重 refs，并证明无 refs 时无事实调用且仍有保护判断。保留 false、0、known/unknown、DECLINED、不确定或未采集。不使用多余事实。
- AS05/07 保留旧 G2 的实际时钟、同 client、整笔原子、审计、current/historical 与 #320 越权读验收。有限正向采用 J01。对既有 test-only forced rollback 必须见目标错误先发生、零持久效果并区别自然 rollback。无事实可读不代表窗口验证已达。
- AS08 用本地普通 app 及实际 Phase 4 可信写入、G1 最新基线，观察无新角色/权限或传统 getter 旁路。保存测试红绿、正式候选和实际 G1 证据边界。Production 依赖按本次 Plan §6。

## 正式 55 失败台账

正式 [Integration 日志](https://github.com/pyxm1618/xiaoshuyin/actions/runs/47494812721/job/145595603652) 的 L1622、L1821 分别是 83 中 29、27 中 26 失败。这里逐条登记的是原失败，已核对等待恢复 55，已通过 0，确认移除 0，身份未知 0，合计 55。候选之后只增 Spec，下面源码行号对应于 `8286dfea`。Digital 另 54 条、T007 另 1 条原绿灯仍需保留。28 条 Digital 未完成目录 AVAILABLE 前置，另一条在参与者过滤预览断言产生 500。T007 的 26 条都在 activeFixture 的 Select 201 前置收到 409 `ELIGIBILITY_UNVERIFIED`。覆盖判定以表中后续业务关口为准。

### Digital Use 29 项

`tests/integration/digital-use-canonical-no-model.test.ts`。保留原用例与其全部原断言和参数实例。
| 编号 | 日志行 / 源行 | 原用例须实际抵达的行为 |
| --- | --- | --- |
| D01 | 1658 / 1982–2053 | RC 目录先 200 AVAILABLE 且精确项，真实 Definition retire 在初读之后、最终定义链锁前完成，后续 200 NONE_ELIGIBLE 空集。保留 RR 200 UNAVAILABLE、零 Compliance 读。 |
| D02 | 1663 / 2079–2115 | 底层 preview 必须 allowed，普通照护者目录再排除需要参与者的已批准项。外部 200 NONE_ELIGIBLE、ELIGIBILITY_BLOCKED、options=[]。初选被专业或 Participation 否决，以及断言抛出后的 500，都会遮掉目录过滤。 |
| D03 | 1665 / 2118–2226 | 两项各自单列 AVAILABLE，同一有效集合中同时返回两精确项。批准制品轮换、撤回、包无效、到期四变种各真实到达集合验证，200 UNAVAILABLE、ELIGIBILITY_UNVERIFIED、空集。 |
| D04 | 1668 / 2118–2226 | 单独及合列仍 AVAILABLE，只返回第一项。集合证明确认第二项无批准，未知或不能证明集合不够。 |
| D05 | 1672 / 2274、2339–3648 | 本人来源普通 Draft 正例。默认无 proof/重复 inclusion 409，缺签名与越 key cutoff 原 500，无写。内外层到期、后验发现发布失效、真实 SQL/审计/链接/回执故障均原子回滚。并发 Select/Propose 与大小写 UUID 重放均 201 但只写一次，绑定当前主 Case 与准确来源，旧键退役/重新登录和精确历史保持原码。真实 Definition retire 后再发或重放 Proposal 被拒，历史仍可读。 |
| D06 | 1675 / 2275、3343–3346、3404–3413、3561–3587、3615–3622 | Guardian observation、固定复核日、正向 Draft。日期越窗 409 PLAN_REVIEW_WINDOW_INVALID，监护解绑后选择、提案与历史 404。恢复监护后历史正常，真实 retire 先于 Proposal eligibility 到达，409 ELIGIBILITY_BLOCKED、零增量。 |
| D07 | 1678 / 2276、3343–3346、3589–3609、3624–3639 | Guardian relay、固定复核日、正向 Draft。日期越窗和 retire 断言保持。已授权历史可读，未覆盖 Case processing 的 U14 grant 在撤回前后均 404 CASE_NOT_FOUND，不能把转述变成孩子本人同意。 |
| D08 | 1681 / 2277、2359–2404 | Safety Hold 先获得实际业务锁并成功，Select 409 SAFETY_HOLD_BLOCKED，选取、审计、回执皆零，重放被阻断。 |
| D09 | 1684 / 2278、2359–2404 | Select 先获得实际业务锁，201 且选取、审计、回执各一。随后 Hold 200，后续重放 409。 |
| D10 | 1687 / 2279、2577–2628 | 真正 SQL 密钥退役先于 verifier 锁获得。到达签名提交边界后 Select 原 500 INTERNAL_ERROR、完整快照无变化。 |
| D11 | 1690 / 2280、2597–2654 | Draft 先持真实 key lock，观察退役写方被 PostgreSQL 阻塞。有效选择 201 一次。退役后同键回执 201 相同，新命令键路径 500，无副作用。 |
| D12 | 1693 / 2281、2543–2574 | Consent revoke 先提交 200 REVOKED v2，Selection 409 GOAL_NOT_CURRENT 且零增量。Goal 保持 CONFIRMED/NEEDS_REVIEW，重放保持原拒绝。 |
| D13 | 1696 / 2282、2543–2574 | Selection 先提交 201，选取、审计、回执各一，随后 Consent revoke 成功。Goal NEEDS_REVIEW，重放 409 GOAL_NOT_CURRENT。 |
| D14 | 1699 / 2283、2508–2540 | 源回答 correction 先提交，Select 409 零写。Goal 仍 CONFIRMED/NEEDS_REVIEW，重放 409，按新 Case 版本重发为 GOAL_NOT_CURRENT。 |
| D15 | 1702 / 2284、2508–2540 | Select 先 201 并各留一份，后来源 correction 成功，Goal 重新复核，旧重放和新命令 409 并无重复写。 |
| D16 | 1705 / 2285、2418–2505 | SESSION_IN_SQL。普通已验证会话尚有效时抵达实际 intervention_instances INSERT，过期触发器和 rollback-surviving sequence 见证，原 401 UNAUTHENTICATED，全部回滚。 |
| D17 | 1708 / 2286、2418–2505 | RELEASE_IN_SQL。真实有限发布仍有效时抵达相同 INSERT，跨发布截止后原 409 ELIGIBILITY_UNVERIFIED，序列见证且完整回滚。 |
| D18 | 1711 / 2287、2418–2467 | SESSION_BEFORE_SQL。先见有效精确发布检查，观察当时尚未到期，屏障跨会话截止后在 SQL 写前得到 401，零作用。 |
| D19 | 1714 / 2288、2418–2467 | RELEASE_BEFORE_SQL。先实际验证当前精确发布，跨发布截止后在原 SQL 写前得到 409，零作用。 |
| D20 | 1717 / 2289、2913–3333 | SUCCESS。无保护事实的 200 UNVERIFIED 不能激活。事实更新需重新确认，BLOCK/UNSURE/调整保留业务状态。非授权 404、错 hash/旧前任 409。首次及换版以实际 pg-boss 故障证明原子回滚，正向并发确认与登录后重放只一次，实际 Phase/Plan/Task/Schedule/Job/审计/事件及后继替换准确。精确历史保留，真实退役后 ACTIVE/NEEDS_REVIEW 且重放 409。 |
| D21 | 1720 / 2290、3085–3095 | Feasibility 已达 READY_TO_CONFIRM，真实 Consent revoke 先拿锁并提交，Confirm 409，失效投影无 feasibility，零激活。 |
| D22 | 1723 / 2291、3097–3114 | 激活先获得锁并真实提交 ACTIVE/CURRENT，Consent 再撤回。精确 ACTIVE 历史及原 confirmation 仍 200，Plan 与 intervention NEEDS_REVIEW、无 feasibility，原确认键重放 409。 |
| D23 | 1726 / 2292、3116–3140 | 真 Safety Hold 后 Confirm 409 SAFETY_HOLD_BLOCKED，PENDING_CONFIRMATION 留存，无 feasibility 摘要或激活副作用。 |
| D24 | 1729 / 2293、2995–3082 | EXPIRY_GET_RELEASE。有限窗口内先激活 200，随后 GET 在已观测的实际保护事实读取期间跨发布截止。GET 200 ACTIVE、Plan/Intervention NEEDS_REVIEW，原确认可看，不返回 feasibility。 |
| D25 | 1732 / 2294、2995–3082 | EXPIRY_GET_PROTECTION。有限 Goal 保护证明读取跨截止，GET 200 ACTIVE、Plan NEEDS_REVIEW。独立仍有效的 intervention CURRENT，原确认保留，无 feasibility。 |
| D26 | 1735 / 2295、3015–3064 | EXPIRY_FEASIBILITY_REPLAY。先有限窗口内取得真实 READY_TO_CONFIRM 回执，重放经过真实读取屏障跨发布截止后 409，零激活、不得只读旧 receipt。 |
| D27 | 1738 / 2296、3015–3082 | EXPIRY_CONFIRM_REPLAY。首次真实确认 200，重放到达实际读取屏障并跨发布截止后 409。不得返回旧的成功授权。 |
| D28 | 1741 / 2297、3022–3056 | EXPIRY_SESSION_REPLAY。短会话由普通登录发行，原 feasibility 的重放到达真正事实解析后跨会话截止，401 UNAUTHENTICATED。 |
| D29 | 1744 / 2298、3022–3056 | EXPIRY_GET_SESSION。先取得 ACTIVE，短会话 GET 经过事实解析后跨截止得 401。真实重登同一用户精确读回原 ACTIVE response 200。 |

### T007 26 项

`tests/integration/phase4-caregiver-execution-feedback.test.ts`。经真实 TCP 登录、Case/Goal、Select 201、Propose 201、Feasibility `READY_TO_CONFIRM` 200 和 Confirm `ACTIVE` 200 后才进入原用例。
| 编号 | 日志行 / 源行 | 原用例须实际抵达的行为 |
| --- | --- | --- |
| E01 | 1822 / 306–420 | EF11。实际 `app.commit_caregiver_checkin` 拦截。签名后重复、矛盾、类型、准确 Case/Plan/事务/跨连接/密钥/时间/MAC 变异被实际 DB 拒绝 42501 或 P4E01–04，所有快照相同。key/release/protective 三个 wait 分别观测 pg blocking 后跨目标截止，最后未变异请求 201。 |
| E02 | 1824 / 422–437 | TCP GET 精确 ACTIVE Tasks/Follow-up 200，Task 真 DB 身份和 PENDING/CURRENT，未反馈集合为空。Schedule SCHEDULED、原追踪模式与 ETag/no-store。 |
| E03 | 1826 / 439–468 | 同一反馈并发请求和真实重登的重放均 201 相同，只写一条 Checkin、审计和回执。历史精确还原，Plan 和其他状态保持。 |
| E04 | 1828 / 470–494 | 确定性 Safety 调用 200，Active Plan 原文 hash 不变，Task PAUSED、Schedule 与 job 取消，后续反馈 409 SAFETY_HOLD_BLOCKED，无关 Case 快照不变。 |
| E05 | 1831 / 504–531 | 严格字段、大小写归一后重复来源、query/header、超大输入真正 HTTP 422 VALIDATION_ERROR 零副作用，未提供的 GET 路径保留 404。 |
| E06 | 1833 / 533–553 | 分别写入 UNKNOWN、NOT_EXECUTED、COMPLETED 与负面原文 201，GET 精确呈现。Checkin/审计/回执以外快照相同，Plan 200 等同原文。 |
| E07 | 1835 / 555–573 | 同回执 canonical uppercase UUID 201，全字段/顺序变化 409 IDEMPOTENCY_PAYLOAD_MISMATCH，重复提交 ID 与旧 Case 各自原冲突码，独立反馈真写。 |
| E08 | 1837 / 575–605 | 跨 Family、错 Case/Plan/Task、未知/其他人私有来源与无权用户，按同一非枚举 404 CASE_NOT_FOUND，响应只有 code/message，零变更。 |
| E09 | 1839 / 607–626 | 本人、监护观察、转述、完整 Checkin 链先 201，DECLINED/UNCONFIRMED 原样。解除监护后有无旧 receipt 都 404，历史整包隐藏。 |
| E10 | 1841 / 640–669 | 23 个有共享祖先的真实图可提交。到达 054 写入，实际 3s SQL 上限内成功，无 DB 错误，保存原引用。 |
| E11 | 1843 / 671–714 | 同一合法前置路径抵达真实 054，再以内层隔离签名断言乱序、循环、外部边、外部来源、缺失边均 DB P4E04、外部 404 CASE_NOT_FOUND、零作用。 |
| E12 | 1845 / 716–729 | 已授权却过期/冲突的来源可引用为历史，报告 201，历史保留 UNKNOWN、担忧和原引用，FACT 行增量为零。 |
| E13 | 1847 / 731–755 | 先真实反馈 201，再独立覆盖空、重复、未知、BLOCK、改 revision、过期、非法 infinity 的 Goal proof，写和重放 409 PLAN_EXECUTION_BASIS_UNAVAILABLE，Tasks/Checkin 历史 200。随后单独撤回发布验证 ELIGIBILITY_UNVERIFIED 或 ELIGIBILITY_BLOCKED 的原枚举。 |
| E14 | 1849 / 757–771 | 当前版本及合法 Goal proof 都存在，先写 201。仅撤下 T007 同一事务隔离授权后，写和重放 409 PLAN_EXECUTION_BASIS_UNAVAILABLE，历史 200、Task NEEDS_REVIEW。 |
| E15 | 1851 / 773–795 | EF12。报告先持真实锁则 logout 写方被阻塞，报告 201、logout 204，旧会话 401。另测 logout 首先完成时拒绝。 |
| E16 | 1853 / 797–815 | 旧会话 logout、账户禁用、重新活跃后旧 epoch、已过期 token 各 401。同一人重新登录凭新会话可重放原 201 回执。 |
| E17 | 1855 / 817–860 | v1 真实报告，明确 TEST_ONLY Review 前提后走真实 v2 Proposal/Feasibility/Activation。v1 报告/任务/已取消提醒精确保留，跨版本来源或旧 Plan 写拒绝。v2 新报告 201。Hold v2 不改 v1 历史。 |
| E18 | 1857 / 862–876 | `checkins` INSERT 真实触发器抛错，500 INTERNAL_ERROR，所有业务快照完全复原。 |
| E19 | 1859 / 862–876 | `business_audit_events` INSERT 真实触发器抛错，500 INTERNAL_ERROR，已暂写的 Checkin 及其余作用一起回滚。 |
| E20 | 1861 / 862–876 | `idempotency_keys` INSERT 真实触发器抛错，500 INTERNAL_ERROR，已暂写的 Checkin、审计及其余作用一起回滚。 |
| E21 | 1863 / 890–914 | 会话初始有效。实际 PostgreSQL 等 Case lock 后跨会话截止，再释放得到 401 UNAUTHENTICATED，快照不变。 |
| E22 | 1865 / 916–948 | 报告先持 Case lock 使 Hold 排队，报告 201，Hold 200，后续重放 409 SAFETY_HOLD_BLOCKED，精确历史 200、Task PAUSED/NEEDS_REVIEW。 |
| E23 | 1867 / 950–984 | EF13–EF15。独立各 Task 状态、job 可取消/终局状态与 revision/key/payload 三种错配。只抑制应停任务/匹配 job，hash 与终局保留。Hold 重放幂等。 |
| E24 | 1869 / 986–1009 | 精确 schedule suppression UPDATE 触发真实错误，Safety 整笔回滚。移除测试故障后同一 Safety 操作真实成功。 |
| E25 | 1871 / 1011–1038 | 先报告 201，Hold 后精确历史仍可读，提醒取消。实际 Staff ResolveRisk 到 WAITING 且保持同样的历史/取消记录，反馈 CASE_NOT_CURRENT，job 仍 cancelled。 |
| E26 | 1873 / 1040–1047 | Hold 后普通 app 对精确取消的 schedule revision 直接入队，被真实数据库 23514 CAREGIVER_FOLLOWUP_SAFETY_BLOCKED 拒，所有 job 和其他作用与前快照相同。 |

### 夹具和拒绝位置

- 复用 `tests/support/protected-publication.ts` 的普通 app 员工登录、独立 author/reviewer、createCandidate/successor、review 和 051 真实发布。Admin 限在隔离测试设置 Staff 任命、已有 retained CURRENT fixture 和观察者。实际 Phase4 场景按计划验证 scoped 发布、审批与 Review 格式，旧夹具固定 ASSESSMENT 的范围需明确调整为适用 PLANNING／EXECUTION 的测试范围，按现行 Owner 的 Scene/stage/年龄/locale 对应。独立 Qualification 和 Approval 采用可撤回受控源，多项目录另外提供有版本、锁和负结论的完整集合。既有 T007 测试专用 exact transaction 能力单独证明。禁止用 direct 017 插入、point provider、强制 GUC 或伪造生产专业授权。保持真正受生产路径保护的普通 app role。
- D02 建立真实 ACTIVE case participant UUID 并观测底层 preview allowed，避免旧 `CASE_PARTICIPANT:<uuid>` 误入 UUID SQL。随后虚假不可核验或误发 500 都不能替代原 200、NONE_ELIGIBLE、ELIGIBILITY_BLOCKED、空目录。
- D16/D17 到达真实 057 内层 INSERT，跨期限后保持 P4D01/P4D02。D18/D19 锁后、写前可观测。D05 的原 key cutoff（仍有效 key 却签发过界）、退役和 callback 后置各自单独作证。正常签发若已剪裁 key 截止，隔离故障注入在真实 057 验证器继续证明拒绝过界的签名，同时合法剪裁正例成功。D10/D11 保留实际退役先胜、持锁命令获胜和 key 退役后的合法历史重放。
- EF11 的三个排队场景隔离观测实际等待和真实 054，分别证明 key 截止与 release / protective expiry。公开错误可能同属 409 或 500，内部目标动作、数据库错误和前后作用必须匹配，不能被同码的更早拒绝遮掩。D24/D25/D26–29 分开控制实际有限发布、保护事实和会话，禁止临时改 JS 日期来假装真实已发布证据。合法有效期内的正向和并发 winner 实际提交。
- 逐条比对最终正式 Vitest named case（含 25 参数实例和 T007 全 27 条）、断言/屏障与失败行。记录旧 55 条通过数和每条目标业务位置。删除、跳过、批量改码或只给汇总 count 均不通过。全套测试还要保留单项轮换而无同时集合保证的原负例、旧 phase4 DB 和旧 #320 授权回归。

## Analyze 与 Audit 1

Analyze 完成四项交叉核对。已逐项验证J01–J07/JA01–JA07 与 Tasks/SQL 消费行，AS01–AS08 与获准继承的证据，实际生产文件与 Registry，同名回归与原业务拒绝位置。根、完整目录、真实期限位置、结算未知以及钥匙/队列的影响职责有具体实现方案和可证验收。Audit 1 本阶段唯一未通过门禁为 Main Registry 对拟议 074 的精确 Phase 4 DB Owner 准入。Planning Freeze 待该门禁关闭后按 #330 登记完成。#358 共用范围在接管时按当前 Head 复读。技术实施、实际来源、专业批准和发布各依实际证据推进。#320 评论记录本次精确 Blobs、Analyze 与门禁状态。
