# PC-B1 · 首答决定关联与后继阻断

2026-12-15，Phase 3，沿用 spec.md PC2–3、MP6–7、V1-C21/28、技术 §11、§28.2、§32。补 9d3200cb 的 B，不改变 A 原审。仅规划一个 Mode B EXACT，db/migrations/112_a2001_decision_binding.sql，001 负责授权链后继，031 负责绑定。没有新增登录、消费者、HTTP 或模型调用。

## 可先制造的部分

1. #463 可先交付封闭存储，#478 可在没有绑定时写决定。按正式前驱顺序安装两者后再用 112 从绑定单向引用原决定。核 schema_migrations 的实际前驱、pg_catalog 的列、类型、约束、触发器、函数身份及 FORCE RLS。未装隔离角色也必须可迁移。不得修改 102/107/110 或让它们反向依赖 112。112 号被占或实际合入差异影响接口时先复核。
2. 102 表增非空 decision_id UUID、decision_version 正整数、model_basis_id UUID，唯一 decision_id。在 consent_records 增非部分唯一索引 (id,version,model_basis_id)，绑定用同序不可改删复合外键。110 的部分唯一索引不能当此 FK。沿原 run_id、题位和 message_id 唯一约束。102:62 的整行比较已禁止替换新增列。无默认值、无回填。持排他锁执行非空列变更，以实际 DDL 验证旧行，不能依赖 FORCE RLS 下空 SELECT。任何旧绑定均停下核原依据。关联只能证明具体版本存在，不能证明 GRANTED、锁序、主体或未失效，仍不授 INSERT。
3. 在 consent_records 加行级 AFTER INSERT 触发器，限定模型用途且 supersedes_id 非空。110 的 BEFORE 校验和实际 append_a2001_decision 已负责本人、同链、单后继与原授予撤回。触发器固定表与操作，使用 NEW.supersedes_id 和 NEW.version−1，禁止把新依据或新案版本当作旧值。在家庭和案锁内先按原决定 id 普通 SELECT（避免 FOR UPDATE 被更新策略过滤而误判无行），再核数字版、家庭、案、账号、本人、节点、访次、题版和包版。存在但不符即整笔失败。无绑定正常返回。已找到的行须 FOR UPDATE NOWAIT 再读复验，行消失或写入数不符即失败。仅首次设置 revoked_at，沿用 102 时钟和不可逆保护。已停用来源也要能阻断，不查当前空题、Run、队列、审批有效期或新资格。冲突 NOWAIT 整笔回滚，沿用 001 原序重验。审计或幂等失败须回滚后继和阻断。
4. 固定 search_path，限定全名，触发函数 SECURITY DEFINER 属既有受 FORCE RLS 的 xiaoshuyin_migrator，撤销 PUBLIC 和应用 EXECUTE，不提供可传 id 的更新函数。限定实际 110 写入登录及触发上下文。新增仅该角色在受检 Consent 登录触发期间的绑定 SELECT 和 UPDATE 策略，按原决定 id 查找时不得因错版或错题位静默隐藏，UPDATE 只容许本人同案单向撤回。角色延迟安装，使用运行时 to_regrole 和成员校验，缺角色或身份不符先报错，不得静默当作无绑定。核验 migrator 其他可调用函数不能借此读写历史。独立验证普通应用、Consent、到期、对账均无直接写权。保留 099 级联、102 的 pending/terminal 策略与 110 的 model_own_only。
5. 本段只验结构、实际空绑定后继路径与拒绝。真正的非空撤回、040 传播与逐次禁用列入下一段首次正例之前的联合门禁。不能以触发器存在、零行或人为写绑定代验。

## 首笔隔离消费的交接顺序（待审）

- **003/010/028 → 001、030**。在真实已认证首答 challenge 和精确正文可得后，以本人单独资料的受保护出处、处理方、去向和有限时段形成 110 同一 basis 的三个摘要。030 原请求为 hashPayload({accountId,personId,familyId,caseId,purpose,body:{mode:'DIALOGUE',content,firstAnswerChallenge}})。110 key_digest 为 hashPayload(key)，102 command_key_digest 为 SHA256(UTF8(key)) 字节。必须从同一原键分别计算，禁止把规范 JSON 字符串摘要转 bytea 冒充后者。出处摘要的规范输入须由 003 给出并可同实际存入正文核对。依据必须在本人查看、选择前已经匹配，因 110 仅允许退役，不得事后补摘要。自由文本继续 UNKNOWN。
- **012/001 → 030**。保留真实会话、挑战、合规最早截止，原锁序及幂等重放。由 030 在同一 xiaoshuyin_app 登录 READ COMMITTED 连接发起受保护预核，调用 110 lock_a2001_choice(c,n,v,cv,processor,destination,source_hash,request_hash,key_hash)，取唯一 id/version/basis_id/policy_version/deadline。不另开 Consent 池。数据库须在消息前保留受保护事务事实，写消息时核精确输入并关联新 id；预核调用本身不证明真实会话、主体判定或 028/029。未获权不产生暂存。后续沿原 plan 的 B 事务一次消费限制。
- **028/029 → 031**。按原题版和原答复核任务、路由、提示、策略、处理方及去向。只取原题和消息，核准预算与实际版本，不调用模型。输出可重验的 071 task_binding 与最早截止。锁后 003 写消息、012 bind 后以 080 实际链接和 099 锁重验。001 提供已占用阶段的只读核验，逐项核原决定、无后继、未退役、原依据、当前权限和截止，禁止再次要求空槽。
- **030/031 → 001**。先核受保护写方可在原登录上安全发出唯一指针，102 延迟函数可见实际各行，普通应用不能任意写队列或调用通用 CLAIM。写唯一 071、112 所扩绑定、原指针与精确 202 幂等行，重验提交截止，禁止公开 202。随后独立登录通过原撤回 HTTP 追加后继，先观察 revoked_at 非空、Run 仍 PROCESSING、旧指针无法领取，后以受限 102 对账一次取消再零，097 无 GET 到期。全程无领取、读取正文执行、外发或派生。无真实依赖则只验零影响。任何可用的公共轮询、旧执行入口、重放或展示均须证明不会泄露或继续使用。#462 实际阶段与释放仍归 D，不阻塞上述封闭试验设计。
