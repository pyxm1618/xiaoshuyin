# A2001 本人模型用途 · Phase 1 接 Phase 3

冻结输入见同目录 spec-a2001-model-purpose.md。V1 产品 §17.3、§18、§19A，V1-C21/22/28/39，技术 §11、§28.2、§38。Mode B 仅准入 MP1–5 的隔离机制。001 原 plan D-6.1 对监护写入和通用平台的排除不变。本次 POST 只允许 A2001_MODEL_PROCESSING，补评仍由原 01004 内部路径写入。

## MP1–3 本人操作

使用既有 routes/consents.ts、packages/contracts/src/schemas.ts。严格可判别请求，查询重复键、额外字段、错型和未知用途在分派前拒绝。GET 无参保留 getConsentsByFamily 的监护过滤。新 GET 必须有 purpose、caseId，可带 decisionId。新 POST 携 spec MP2 全部字段，expectedDecisionId 和 expectedVersion 同为空或同为所见头。撤回沿用路径 id、独立模型分支传 purpose、caseId、expectedVersion，按库内真实用途及本人原作用域比对，错配不转入旧写路径。保留原监护撤回报文和错误。写带 Idempotency-Key。更新 openapi-spec.ts 和 packages/generated/openapi.json、openapi.d.ts。鉴权后 GET 200，追加选择 201、撤回 200，格式错误 400，跨人案或不可见同一 404，陈旧题位、依据或链头 409，幂等按原合同。禁止错误文本、响应、缓存和日志带出他人、答案、内部判定或可复用凭据。

账号真实会话 → 唯一当前家庭 → 当前本人绑定、成年照护、成员与同案参与权限。当前题位读/写复用 012 生效场景、合规、Safety、响应权限和未占槽校验。按 080 同案 nodeId、visitId、caregiverPersonId 及 questionVersion、scenePackageVersion 和 caseVersion 核对。历史按原 id 读决定及当前状态，不用当前题位替换；撤回只核本人持续管理权限、原链授予头，不依赖新题、当前告知、模型或新授予资格。读回区分未选、授予、拒绝、撤回与是否当前有效；过期/替代/题位关闭仍保留事实。告知全文、摘要、目的、类别、实际处理方及去向、期限、撤回路径和影响均来自能复核的对应版本。缺任何适用依据时禁肯定选择，无法核对所见版本不追加，已存历史仍可管理。每次写在原事务中先锁幂等键、复验本人权限后判重放，再处理新操作。重放仅原事实回执，现效另读。关闭或返回不写入。

## MP4 单一账本与写权限

在 consent_records 扩展 013 的判别 CHECK，原分支逐项保留且模型专属列为空。模型行监护、绑定、请求及补评专属字段为空，复用 case_id、decision_actor_person_id/account_id、notice_version/hash、policy_version、evidence、decided_at、supersedes_id。约束完整非空题位与案版本、来源范围、处理方及去向、依据引用与区间、证据和列一致性。按家庭、案、本人、账号、用途、节点、访次、题版、场景包版唯一版本，案版本为所见快照，变版不得继续用旧授予。首版 1，后继同链加一，保留 014、022 单后继和跨用途保护；撤回只接 GRANTED，复制原范围及依据，不改旧行。禁止 UPDATE/DELETE 及跨分支改写。模型适用依据使用独立只读版本事实，明确起止与停用，不能再建决定账本。仅隔离库由测试管理端装合成依据，缺失时无默认值。

app.ts 只在隔离装配中由 BuildAppOptions 传独立受限 Consent 池，不新增强制环境变量。独立 NOLOGIN 权限角色由隔离专用登录持有，普通 app 和任务身份不可继承或切换。专用连接复用原授权所需最小权限，强制 RLS，非 owner、无 BYPASSRLS。原 family policy 不足以隔离新用途，增加 RESTRICTIVE 条件限制本人账号、家庭及案；普通角色不可直接读模型行或写入，另用限域函数向原 030 事务提供所需核验。独立写函数只给 Consent 角色 EXECUTE，固定 search_path、限定对象、撤销 PUBLIC，独立最小执行者无登录且强制 RLS，校验调用者、会话作用域、真实关联、链和依据。限制原表宽 INSERT/UPDATE 对新行的影响，验证原角色及默认授权。禁止以 GUC 作为签发凭证。决定、幂等结果、最小审计同连接提交。未装配时旧业务不变，不退回普通池写入。

## MP5 事务交接

services/digital-use-assessment.ts 在原 firstAnswerSlot 上提取当前空题位核验供 MP1/2；给已获 012 prompt 的调用者仅在 WeakMap 原 tx 和 pg_current_xact_id 一致时读取同一不可变范围，不提前消费，保留 bind 原检查。不能使用只返回已提交消息的 readCurrentA2001FirstAnswerMetadata。routes/messages.ts 仅新定向命令在 lockA2001FirstAnswerPrompt 后、recordDialogueMessage 前调用 services/a2001-model-purpose.ts 的 lockA2001ModelPurpose。原命令散列与键摘要、本人题位、受控来源判定、处理方全部由服务端提供，未知或混合拒绝使用，不把正文交给模型或日志。无真实判定时普通提交仍按原 201 FAILED，授权存在亦不建任务。

READ COMMITTED 原连接依次为写幂等键、原鉴权、家庭主决策锁、Case、账号和成员复核、重放判断、012 合规及题位、同链、适用依据、决定头。所有操作共用家庭行锁覆盖空链，按完整链键查头，撤回从原 id 定位并跳过题位，过期或缺政策亦可撤回。冲突用 NOWAIT 或既有有序锁，55P03、40001、40P01 整笔回滚并从头复核，禁止在失效事务中降级成功。锁后和返回前以 clock_timestamp() 比较所有区间 [起,止)，最早截止生效。肯定引用仅存原连接原事务，绑定 decisionId/version、范围、依据版本、最早截止及命令唯一摘要，不出 HTTP，复核时重新检查时钟、链与来源。未知时不返回引用。隔离正例限真实合成依据和受控单主体测试材料。无消费阶段不保留可用许可。

## MP6–7 后继依赖

102 实际合入、031 取得受保护绑定写入准入，003 来源范围、010 依据、028 处理方、029 上下文和 027 检索均可核后另审。数据库同事务验证确切命令、080 新消息、099、Run、原决定版本和一次消费，唯一对应，提交前复核，任一失败连队列回滚。首个绑定启用前必须同时完成撤回/替代原版原子阻断、040 CONSENT id/version 实际依赖传播、到期即时拒绝，031 领取、读源、外发、回写及 032 释放逐次重验，033 最小留证。不得以后授予恢复历史，未经撤回互斥证明禁止外发。真实告知、适用决定、主体、专业发布、D6 与外发另验。

## 准入与实施顺序

新增 EXACT 仅限下列九项，均授 001-family-identity-core。原 routes/consents.ts 和 packages/contracts/src/schemas.ts 已持有，无增授。三条独占新路径按顺序使用。

1. db/migrations/107_a2001_model_purpose_enum.sql 仅 ALTER TYPE consent_purpose ADD VALUE，独立事务提交。中间态保留 013 的封闭约束，无法写新用途。
2. db/migrations/110_a2001_model_purpose.sql 安装 MP4。108、109 属并行线，按正式前驱顺序运行，均不借作本线授权。按原 012/013 分文件事务验证，禁止在同事务使用未提交枚举值。实际前驱或排序策略变更需复核。
3. apps/server/api/src/services/a2001-model-purpose.ts 实现 001 读写和原事务核验，禁止另签模型使用凭据。

下列六项只在原 EXACT 的 SHARED 列表追加 001。按 T2–T3 接入，原 owner 保留。

- apps/server/api/src/app.ts 仅隔离池装配。
- apps/server/api/src/services/digital-use-assessment.ts 限 012 当前原题位复用与受保护取值。
- apps/server/api/src/routes/messages.ts 限 030 新定向命令的 MP5 核验，不代提交或消费。
- apps/server/api/src/openapi-spec.ts 仅上述 Consent 三操作。
- packages/generated/openapi.json 和 packages/generated/openapi.d.ts 只从最终合成源再生成。

多个独立 Audit 1 可共用准入 PR。共享代码后续按 owner 逐段集成，发生同段修改先核实际差异，生成件统一重生，不覆盖并行成果。不得在准入 PR 同改生产文件。
