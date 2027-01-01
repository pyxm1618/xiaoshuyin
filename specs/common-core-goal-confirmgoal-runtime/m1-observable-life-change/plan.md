# M1-1.4 Plan — 本人采用可复盘的现实变化
Planning Freeze / Audit 1 候选。基线 integration 1cbd92bca6a657c62c54e7cc9ac2cb386d3fca50，Spec Head 0eac071ad680d1b7da6357d5b0eace884ae8f471；专项 Spec blob d0e257cff4e2866cdbaf131cd1bafad666af690a，根 Spec blob f289d803403b858fe93aab10a799595b411c6a22。Owner 2027-01-01 11:11:31 正式裁决明确本轮方向；精确 Spec Freeze 已由原 Plan AI1 核，尚待本规划的正式记录、有限治理合入、实际开发准入与 Owner 合并决定。不是已实施或产品 PASS。

## Upstream Traceability
M1-G01–07、M1-GR01–08；U07、V1-C05、V1-D04–07，产品 §2.6；既有 Common Core Goal / ConfirmGoal 单写者、技术 §12.3B.6。只 M1.4；M1.3 是组合验收依赖，不改 canonical flow 或 M2。继承 conditions 原 contracts/explicit-goal-clarification.md、contracts/current-own-goal-baseline.md，保留 120 本人原基线读取用途与精确来源门。Owner 裁决落实已有“现实变化+观察/复盘”，不新增临床原则、专业目录或 Authority 变更。

## Constitution Check / Mode B
原 owner common-core-goal-confirmgoal-runtime 在实际 Main、integration 与 #526 都已有以下六条路径：apps/server/api/src/services/goals.ts、apps/server/api/src/routes/goals.ts、packages/domain/src/goal-runtime.ts、共享 apps/server/api/src/openapi-spec.ts、packages/generated/openapi.json、packages/generated/openapi.d.ts。保留消息 owner 原边界，不改 003/004 internal message writer、003/030/031/001 messages routes、原 Authority、本组之外功能或治理规则。
唯一新增前向迁移路径：db/migrations/126_common_core_goal_observable_life_change.sql。只在独立规划 admission PR 对 .specify/implementation-ownership.json 新增 EXACT/FEATURE 一条。实际 Main 最大迁移/登记=115，integration 文件最大121/登记最大125；#526 文件与登记最大125，#527 规划文件最大121，#490 文件最大115；上述实际活跃候选及有效 registry 未见 126。保留旧编号和 124/125 原字节。最终开 admission 时由唯一协调人核最新编号；正式 Audit1/适用 CI/Owner 合入方可在实施候选消费，无 SQL、业务代码、change-binding、Authority 或扩大 grants 搭车。如确实出现同号，回有限规划与登记，不直接挪号逃门。

## Implementation Plan
### G01 本人可核现实变化载体
用已有 goals.clarification JSONB 的新严格 PERSONAL_GOAL_V3；V2/legacy 原样解析和保存旧协议，Goal/SAVE 不可变后继、原 CONFIRM 保持。新对象 realityChange 是可部分保存的严格结构，正式必须齐全；目标是**同一具体生活事件可实际记录与比较**，非“我已明确”勾选、任意标签加数字、自由文本计数指标或分类器。下列有限载体需由同一实现建立 Zod/TS/SQL exact 合同和结构对照：
- definition：实际同案获准涉及的人/本人报告，真实生活情境、可观察的发生单位：实际看见什么（具体行为/结果、起止或出现/未出现条件），哪种记录可判这次发生。事件标签/自由描述可由本人定义，允许所有普通措辞；不能拿名称作判据，不能代孩子承诺。缺实际定义，问生活里希望看见什么、怎样认出发生；不默认补全、不从已有时长或保护措施倒推出目标。
- measurement：严格通用表示 EVENT_COUNT（按真实事件单位逐次记数，非负整数）、OCCURRENCE（确切事件出现/未出现，布尔）、TIME_OF_DAY（明确的实际本地时刻与时间口径）、DURATION（同定义起止及有限非负值/单位），不是家庭问题/专业阈值目录。对开放定性事件可用 occurrence；不强迫数值目标。具体 record template 在同一定义/版本下包含实际日期/情境、报告者、对应人、观察成立的具体事件/结果、按型实际值（而非评定“是否服从”）；次数的独立事件边界与窗口明确。正式前要有同一事件和口径的实际基线 witness：获准的本人生活报告或实际观察、已明确过去/当前观察期间、相符 typed value/具体观测条件。可由原有本人报告忠实承接，不要求已经有未来改善结果或外部测量；未知、不相关屏幕时长、另一保护观察、材料种类或数字占位不是基线。本人可为原有“本周”明确口径，无需AI猜日期或数值。
- comparison：同一 measure 可运算比较；按型选择减少/增加、出现/不再出现、提前/延后或明确本人目标值/时刻；原观察窗口、复盘点及记录口径均本人明确。方向性合法变化不强制阈值；可用合成记录证明真正执行比较的布尔/数值操作。同版 targetDescription、原 observationMethod/Window 等继续保留可读本人表述与上述结构，不用文字相同来断定现实含义。保留原保护/家长行动/责任/复盘；主变化与保护分别记录。仅定义、校验将来可复盘的规则，不写后续 Phase4 反馈或复盘运行。
- 判据的边界：可程序核验确切实测/本人报告记录、主体/来源、记录/单位/窗口/比较、真实采用关系和原保护；不声称能自动理解或证实每句开放语言、当事人动机或专业质量。“计数:服从”而无独立具体观察定义、报告 witness、记录与比较不能通过；合法定义如实际饭后商量完第二天安排，即便说明含“听话”，不限词。若开发方案只增加若干空泛文本/标签+checkbox，或必须用词表/模型判断，不能以结构数目充证，退回此规划。必须用真实可按具体定义记录并比较的正负样例验证；不能把来源存在当已了解内容。

### G02 现权 prior source、保存和本人采用
- realityChange.baseline 及复用字段绑定实际 current authorized EvidenceRef（原 DIALOGUE_MESSAGE/ASSERTION/OBSERVATION，真实持久化身份及其实际版本/owner；不可杜撰版本），同案、当前 F，属于原 baselineRefs 和 dependencyRefs，现权补充。区分 PRIOR_OWN_SOURCE（真实可读取的当前本人原语/来源、确切引用及可核字段）和 THIS_SAVE（本人此次编辑/新增，诚实归因）。对原先表示充分的情境，在同会话原语和整理稿可直接采用/编辑/拒绝，已知不重新键入；未表达的保持空。保护观察不能自动升格为新主目标，编辑后的内容不冒称来自原语。原 120 first-only/exact ownOriginal 只经原权限使用；仅针对已经合法可见的本人旧草稿/实际原语做忠实整理，必要时受批准的原 A1001/A2003 可见事实。现行 projection 无法合法取回完整内容，登记原责任 owner 的最小 Contract Gap 并另经有限准入；不新增通用历史查询、任意 messageId、内部正文读权或模型服务。仅材料类型不称已核实。
- 用户明确采用本版：SAVE 真实交互选择 adoption DRAFT/ADOPTED；ADOPTED 仅对应完整具体结构与有权当事人的明确实际动作，服务绑定 saved_by 与不可变 Goal version，不接受自报 actor、专业批准或来源真值。自动导航、候选展示、原语存在、默认勾选都不是采用。修改定义/来源/实际口径即新 Goal version、不自动继承采用；最后仍独立 CONFIRM 精确版本和 Case If-Match。原已正式确认历史和确切合法既有历史重放保持，不要求重新填写或重新确认。
- 保存、读资格、确认和重试沿现有 lockGoalBasis/源与主体检查、Consent/Compliance/Safety、release-time 权限和原锁序。直接普通 app 角色只能在原 RLS/insert guard 允许下保存未确认草稿；末端原唯一 SQL gate 核实际采用结构所引用的同一 Goal/Case/F、真实本人、baseline/dependency references 与当前有效权利，不能相信任意自称已核来源。逐项来源内容的证明使用原批准读取面与精确 source，若不可能则留草稿或回相应 owner；不放宽 SQL 权限、擅自读取其他正文或把模糊条件算通过。

### G03 V3 draft / formal gate / 126
- M1 数字使用新的正式 ConfirmGoal 需完整可核且真实采用 V3、既有实际三域保护及原全部基线、观察方法/窗口、家长行动、其他真实责任与复盘。旧 V2/legacy SAVE 和 exact hash 协议保留，缺新结构的旧未确认稿只存/读，合法后继明确采用才可确认；非数字使用原批准路径保持，不硬套行业域判断（本轮不扩至其它场景），不回填历史确认。V3 的正式判据不依赖旧整答服从示例，更不增加任何词/同义词；真正观察变化合法含这些词正常通过。
- V3 暂未明确顶层观察方法、窗口、家长行动、复盘点等，允许显式空字符串/空数组只作为 UNCONFIRMED 草稿，原 legacy/V2 条件与已有草稿特例不扩大；不得填假陈述或数字。原真实 raw target/期待保存，原当前 F/Case、已获准 baselineRefs 和 mandatory dependencies 仍必须真实；未有合法基线只保留原获准对话/待稿，不造 Goal/evidence。现有 026 非空条件只必要有限区分，所有正式最低值不减。新迁移 126 forward，不改 125/先前已发 SQL：V3 JSONB strict/partial/formal 与实际读取、TS、Zod、confirmGoal、app.confirm_goal_transition 的同一 typed/权利/版本门；原 guard 和不可变版本链、RLS、059 原自身责任、120 narrow owner marker、原 lock/expiry、幂等、家庭与参与者检查均保留。最终 app.confirm_goal_transition 仍唯一写 PLANNING，当前 confirmed/current F、真实 A2010 与 incumbent Goal exact lock/全部相关来源保持至 settlement；不能新增 phase writer 或只在 HTTP 拦。新定义不改原正式历史。不存在声明既有无关保护或单元测试数为此功能已通过的捷径。

## Verification Plan
定向 TDD current-goal-read、first-goal-baseline-recovery、goal-self-responsibility、goal-target-compliance-finding2 原 test seam。真实隔离普通角色 PG，121→124→125→126 向前及 fresh all migrations；保存旧合法历史/版本/权限/同键回执，旧草稿转新版、V3部分稿；TS/Zod/实际 SQL type/read/confirm parity。原三个服从表述（同旧完整 V2）合法保存，GET/HTTP/直接普通角色锁定末端均拒绝 CONFIRM；任意语句+按钮、空泛名及数、仅时长无保护、虚假源、缺项同样拒。真实同案生活改善（含原同词）与开放非目录新事件有本人定义和可核口径，实际采用/比较/正式确认，来源真、prior 直接采用无需重填/编辑真实归因/拒绝。普通真实请求+PG 精确 F/Case/Goal version、同键/失权/撤回顺序/重登/迟到，默认拒绝回归、保护与历史原样。M1.3 三条实际重核链 + M1.4 合格正例必须在同 BE 候选接通，最终 FE 两入口真实操作、请求与 PG 观察；仅合成/已准入外部条件。既有 A2010 成功不等于 ConfirmGoal，只有本版真正明确确认才 PLANNING。适用正式 CI、新独立 A2 与 Owner 真实合并及合后检查分别保留，不以技术测试数充产品验收。

## Dependency：真正可用的单一后端修复候选
- Mode B 先合独立规划 admission（本规格/plan/checklist/tasks/analysis +唯一 126 registry），无产品实现/manifest。在现有基线并行原 C01 独立受保护事务、原授权/读取/历史回归及新测设计；不能消费未准入 126、不改 125 或旧线。
- #526 精确 d83a6dce 的已知目标与 A2010 三链缺陷无需先合入保护 integration。可新建**完整同仓**候选，保留该真实历史与有效成果、合入实际已获准 admission base，继承原 #527 的真实 C01；#526/#527 原 PR/分支不动。D01 原规划明确要求 #526 真合后接线；转入同仓完整候选是不同依赖前提，必须由对应原责任人先走有限新 Specify/Clarify/Spec Freeze + 精确 Plan AI2 Audit1/适用实施授权，核组合祖先、实际基线、契约与受影响重验，不能以本1.4计划自动许可 D01。整个结算仍在同一后端 owner 保护下，正式 FE 消费必须等真实 BE 合入适用保护分支后独立同步。
- 组合 PR 使用已包含真实126 admission 的保护 base，故最终产品净差不包含 registry 修改；只有 #526 原净差、实际获准 C01/重冻结 D01 和 M1.4。治理规则要求有产品净差的 PR **exactly one changed change-binding manifest**；新组合候选将旧 #526 family-review-direction-20261231.json 和实际 #527、126 绑定在最终精确 diff 中收敛一个 union manifest，所有 changed path 只归一个已有有限授权 owner，合并共享 OpenAPI 一次生成和适用 G1 inventory，不叠第二/第三变更绑定，不漏路径。保留原 PR/commit 祖先及原证据（不修改或删除原线）。完整候选独立 Audit2、唯一 merge window、适用 CI、Owner 合并决定、合后确认；若仍留三条 A2010 故障或1.4 反例，不能以这个组合报可用完整 M1 上游/产品 PASS。不抢改原 PR，不代 Owner 关闭、合并、强推或部署。
- 后端完整正式合入后由 FE006 独立同步生成合同，既有双入口实际消费、显示中文真实来源与可回到的阶段；再验证真实组件同案连续与重登。M1统一独立产品复审，未经通过和明确许可不进入 M2。
