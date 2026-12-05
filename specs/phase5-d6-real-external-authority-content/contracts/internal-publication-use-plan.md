# 内部专业发布受保护使用 — 有界 Plan / Checklist / Tasks / Analyze / Audit 1

## 0. 结论、角色与授权

- Planning AI 2，2026-12-05；仅审查 D6 与 016/017 的这个依赖，不是 Development、Audit 2 或全项目审计。
- 基线 HEAD：`d7ae2d18dfe057afba55e3f16a14035540fe7480`。本轮仅写本文件，不改生产代码、Authority、registry、其他文件、分支或 PR。
- Owner 已批准内部守卫的有界规划、有限路径登记准备、Audit 1；**尚未授权实施**。D42 保留原稿、具体冲突不启用；已有资格/批准记录入口已选择提供，路径尚未收到。
- **复审 Audit 1：PASS — 仅第一组 G1 的规划内容；可按下表精确内容身份记录 Planning Freeze。** Planning AI 1 已在 Owner 批准的有界工程范围采纳 RC + try/NOWAIT，并收敛 017 PKU-01–04/T1707–T1709 与 D6-09/T011，无需 Owner 再选择锁/await 工程细节。SQL/RLS 的 RED/GREEN 是获准后实施验收，不是要求规划阶段先写生产 SQL。
- **实施仍未授权**；072 仅是未提交 registry 候选，须 Owner 合入准入、核验生效，再明确授权开发。本结论不批准代码、Audit 2、合并、真实接线或生产。
- #320 Head `0d87e99d6661278c4b3dee9aeb5e27632c123b54` 保持不可修改、不可合并；这里只定义上游接口交接，不接管原 writer。
- 真实资格、具体版本批准、可执行资格/独立 proof source 撤回保证仍未定位，生产正例保持 unavailable。缺少这些记录不阻塞获准后的**合成机制开发**，但阻塞真实接线、发布及 D6 结项。

## 1. 审查输入与精确绑定

遵循 `AGENTS.md`、`.specify/README.md` 的 Spec Freeze→Plan→Checklist→Tasks→Analyze→Audit 1→Planning Freeze→Owner development authorization；本文件复审 Planning AI 1 已收敛的现有 feature artifacts，不替代它们。以下均为当前实际文件 `git hash-object` 内容身份，未提交的候选不是新的 Git Head；四 Authority 与 016 内容保持基线身份。

| 输入 | 本次读取的 Git Blob |
|---|---|
| `Docs/总产品需求.md` | `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` |
| `Docs/总体技术架构.md` | `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` |
| `Docs/V1产品需求.md` | `139cbe39153fcc5303b46a9d0f2b77e37a547030` |
| `Docs/V1技术设计.md` | `f84ed89710bf040500f520e5b6e82362c2cd5a26` |
| D6 `spec.md` / `plan.md` / `tasks.md` | `2159c00ecd5ed75dc95ecf345292a1de1ad2ed9c` / `9c57cab34db8c710ffc0dea0a2c85c55df6d29b5` / `c7bb46facdaf074c1c6afd5c8cf938569c785179` |
| D6 `checklist.md` | `3da32f838114c82c7e96300d1ab7607a75255e5f` |
| 016 `spec.md` / `plan.md` / `tasks.md` | `5bc22645af2008d6f774e39f57bae391fa2543c7` / `41300acbce1fd973d478348185f5d8860f4da841` / `76805596e6a3dff389317207d8e4c14040127698` |
| 016 `checklist.md` | `f35f31b93758eeb98a2c53cbae1dcdc1f5b6f837` |
| 017 `spec.md` / `plan.md` / `tasks.md` | `f98157a73c6f2cb486180a2407cf5e306afd6247` / `5677693b4f10cdc1db9888d87820b21e9d3e4886` / `fd3a1bb5b5f20292beebdb68805fa0d39cef7e9a` |
| 017 `checklist.md` | `d2c46063e601d4636549226fa56fff6ab4be2361` |
| `.specify/implementation-ownership.json` 候选 | `1203d12eb83af31ebfdf8ad10b03197b68603661`；仅新增 EXACT 072→017，未生效 |
| [内部提案](internal-publication-use-proposal.md)，当前未提交内容的 `git hash-object` | `6d6d2b4ab426728b17eb851bfac00ccf565d82c2` |
| [SQL probe](internal-release-lock-probe.mjs)，同上 | `7c91ca9108895549d8c789734e2867780c82861e` |
| [依赖交接](dependency-handoff-20261204.md)，同上 | `a4f387fde952ae829812f1fc541625ade8c9aa71` |
| [probe 结果](internal-release-probe-result.json) | `1e14d670d0d8eab45096f0887a4488740b63e967` |
| [D42 准备脚本](prepare-phone-contract-disposition.mjs) | `ecc0aabfeac43ef1ae2409518ce7e32d94ad85b5` |
| [D42 候选](phone-contract-publication-candidate.json) | `f1ed70f2688d39cf2a24396668f1816ad872d539` |
| [候选验证脚本](validate-phone-contract-publication-candidate.mjs) | `76b6b1a0066f85cc165824d09e2a1b230b7b3a5d` |

proposal/probe/旧交接 hash 本次实际刷新后仍与前轮相同，不按口头变化假设填新值。新候选 artifacts 的具体 delta 已独立读取；`git diff --name-only -- apps packages db Docs` 为空，072 SQL 文件不存在，registry JSON 比对仅一条新增且无删除/旧规则变化。`contracts/safety-rule-intake.md` 的独立 B03 增补不在本次 G1 Audit 1/Planning Freeze 覆盖内，不能用这个结论批准 Safety 规则或该项业务判断。

相关 Authority：总产品 §31A；总体架构 §19A.2/19A.4；V1 产品 Professional Reviewer blocking dependencies、V1-D42、V1-C34/C35/C37、V1-X01；V1 技术 §7.0、§12.6、§13.1、§28.10、§32.9A、§40 与 Phase 5。这是 Phase 5 D6 的依赖准入，复用 Phase 3 的 016/017，不另建路线。

本次直接读取了现行内部 release/retire/dependency-impact 服务与 repository、025/026/028/051/058/060 的有关权限和提交结构、021 Staff/Account mutation trigger、029 grant/revoke、032 Intervention UPDATE RLS、事务封装、016 authority interface/eligibility，并只读获取 #320 实际 diff。没有运行隔离 probe 或业务测试；probe 的 PG18 实测为主会话提供的机制证据，不登记成本审查的新业务验收。

## 2. 必要 requirements（现行需求的实现投影）

`IPU-*` 仅为本补充的技术验收索引，不产生新的产品 Authority。Planning AI 1 已收敛映射：PKU-01→IPU-01/02，PKU-02→IPU-03/04/06，PKU-03→IPU-05，PKU-04→IPU-07/08；D6-09 仅消费 017 依赖。首组范围以下述 G1 为准，不因这些总体追溯而扩大到后组。

| 索引 | 必须满足 | 上游 / 现行下游追溯 |
|---|---|---|
| IPU-01 | 内部 publication、Staff、资格和 proof source 四种事实分离。approval evidence 是已消费证明的绑定 witness，不是独立批准签发源；签名/已发布/Staff 不能推导资格或真实批准。 | V1-C34/C35/C37/X01；D6-03/04；016 FR-011–025；017 Reviewer/Approval/Release §§62–76 |
| IPU-02 | exact asset→Knowledge version/evidence 的唯一映射同时核对 content/source/semantic hash、scope、Scene/package、proof、reviewer tuple；无映射、多匹配、任何漂移均不读取适用性 facts。 | V1-C37/D42/X01；D6-04/05；016 FR-013/014/021–031/036；017 T1703/T1704 |
| IPU-03 | 内部版本退役/替代/失效与从合法 facts read 到最终 evaluator/必要写入的区间串行化；撤回先提交零适用性 facts read，读者先准入则撤回等待至事务结束。 | V1-D42/X01、V1 技术 §12.6/§13.1/§32.9A/§40；016 FR-023/036/049/057/058；017 Concurrency/Consumption |
| IPU-04 | Staff revoke 与 Account Disable 复用 021/029 的真实 Authority 锁；新读者不得加入 actor→version→reviewer 的阻塞环。时效另用数据库 wall clock，不把持锁解释为延长有效期。 | V1-C34/C35；技术 §28.10；D6-03/04；016 FR-016/017/024；017 T1703/T1705 |
| IPU-05 | 家庭无新增专业 UPDATE、Staff inventory、角色切换或 ADMIN 权限。固定 SECURITY DEFINER 函数仅锁精确可见 publication，FORCE RLS/最小 ACL 保留；用途/GUC 不是认证。 | V1-C34/C35；技术 §7.0/§28.10；016 FR-047/051–053；017 T1704/T1706 |
| IPU-06 | 受保护 callback 使用同一真实家庭 Tx；Authorization、Case/Formulation/definition/package、Participation、Consent、Compliance、Safety 原 owner 不变。事实仅按批准 conditions 的去重 keys 读取；无条件时不调用 facts owner。 | V1-C37；技术 §32.9A；016 FR-033–049/053/054；#320 原验收与 T1605/T1606/T1607 |
| IPU-07 | 真实 qualification / proof source 各有独立 current/revoke/use 合同。仅 resolve/revalidate、签名或 TTL 不保证区间；缺真实合同保持 unavailable，不冒充内部锁已覆盖资格撤回。 | 总产品 §31A、总体架构 §19A；V1-C35/C37；D6-03/04；016 FR-016/021/024/062 |
| IPU-08 | 冲突、失效、异常、连接故障、崩溃均不能返回正例或留下 partial success audit/write；合成测试与真实生产验收分别记录。 | V1-X01；技术 §40；D6 acceptance evidence；016 FR-020/055–060/062；017 T1705/T1706 |

不扩入 Safety 规则、A4003 model/prompt、问卷、Gold、资格平台、第二批准 ledger、新的家庭 API 或 V2–V5。

## 3. Plan：最小内部守卫

### 3.1 真实系统现状

1. `apps/server/api/src/services/professional-knowledge.ts` 已有 candidate、review、release、successor、retire、dependency impact；`professional_knowledge_versions` 保存状态/revision，既有 approval evidence 保存精确消费绑定。不能继续把内部发布系统称为未识别的外部 SaaS。
2. 051 验证签名、当前事务 ID、精确内容/来源/语义身份及时间，再调用私有提交；它既不签发资格，也不创造真实批准。review/release 的网络 provider 和可信 key 缺失时仍 fail closed。
3. 058/060 的家庭 verifier 要求 RR，无 version SHARE 锁，也不持 Staff mutation 锁到使用结束；060 的 ADMIN window 按 writer Account/assignment→reviewer Account/assignment 取锁。它们不是新的 protected-use capability。
4. 021 在**所有** Staff INSERT/UPDATE/DELETE 上锁 `AUTH_ACCOUNT` 与 `AUTH_ROW`，Account `status` UPDATE 锁 `AUTH_ACCOUNT`；029 保留 mutation→operator Account→target Account，032 仅增加 ACTIVE predicate，并未建立资格撤回或新的锁协议。
5. 016 的 production authority/qualification provider 默认 unavailable；interface 仅 resolve/revalidate，没有 callback/lease。现有 Knowledge `professionalContentPackageRef` / `interventionDefinitionRef` 并不自动满足这个接口的 artifactIdentity、string scope、sourceRefs 或发布证明语义。

### 3.2 锁拓扑判定与最小替代

**禁止阻塞式 reader version→reviewer。** 例如读者持版本 SHARE 等 reviewer B 的 Account，写者 B 已持 Account B 等版本 UPDATE，形成两点环。只把 reader 改成 reviewer→version 也不充分：家庭 actor A/既有本地锁已在前，release B 持版本后可请求 reviewer A，仍可形成环。不能用 PostgreSQL 最终挑选 deadlock victim 作为正确性方案，也不能为此重写 029。

选择一个新增的 **READ COMMITTED、短区间、非阻塞新增锁** 入口，保留现有 016 的 RC 与原本地 owner 锁。它不是把现有 017 RR 批量接口偷偷改成 RC。

顺序与约束：

1. 普通 app session，经现有身份/家庭封装与 `requireFamilyAction`；完成 exact local scope 和既有 Case→Formulation→definition chain/package/Participation/Consent 等必要 owner 锁/检查。不得在未授权前读取 protected facts。
2. qualification 与独立 proof source 的受保护合同在进入 facts 区间前建立；任何网络 resolve 不在这个内部 SQL 函数中。前置结果只是 attempt-local 输入，不是 portable grant。
3. 固定 SQL 函数先检查 session、purpose、actor/family/exact Case、`transaction_isolation = 'read committed'`。对 actor `AUTH_ACCOUNT` 用 `pg_try_advisory_xact_lock`（可能已持有），失败必须整笔回滚。
4. exact publication `SELECT ... FOR SHARE OF version NOWAIT`，必须确认**确实锁到一行**；已退役/隐藏/错 revision 返回负例，锁冲突返回可重试失败，绝不能把零行视为成功。NOWAIT 而不是 SKIP LOCKED。
5. 从已锁 publication 的 exact persisted evidence 绑定出 reviewer Account；参数不得自由指定另一个 Staff。对其 `AUTH_ACCOUNT` 用 `pg_try_advisory_xact_lock`。021 已对该 Account 的所有 assignment mutations 加同一锁，因此这里**不需要新增 AUTH_ROW 锁**；现有 ADMIN 协议的 AUTH_ROW 保留。
6. 所有新增锁都成功后，**独立的后续 SQL statement** 用 RC 新 snapshot 重读 exact Staff、Account ACTIVE、publication/evidence/scope 与有效期。不能把取锁和最终读取塞进同一个 CTE/snapshot；不能直接调用会阻塞的 026/060 helper。
7. 本地 callback 与 evaluator、最终 clock fence、必要业务写入保持原家庭 Tx。之后不得再取新的阻塞 owner 锁；先前未发现但必须新增的锁只能 NOWAIT/try 并回滚重试。不得进行网络、第二连接、nested Tx、角色或 reviewer 身份切换。
8. 锁保留到唯一 owner 的 COMMIT/ROLLBACK。回执不是可跨 Tx 使用的 token；事务内结果只有 COMMIT 成功后才可作为本次已完成使用结果返回。任何失败由外层回滚整个尝试，不在子事务吞错后继续读 facts。

这样新守卫不会新增等待边：writer 已持 actor/version/reviewer 任一个冲突锁时，reader 立即退出；reader 先成功时，writer 可以等待 reader，但 reader 不再等待 writer 的新锁。须实际验证三方及交叉 actor/reviewer 场景，不能仅证明常见单 reviewer 竞态。

**RR 不能复用这个入口。** advisory lock 不刷新 RR snapshot；即使撤权已提交、try lock 随后成功，RR 仍可能读到旧 ACTIVE。最小方案明确拒绝 RR/SERIALIZABLE，而非多查一次。如果后续消费者必须保持 RR，则另行规划 exact version/Staff/Account 的 NOWAIT row-lock + 40001 处理、相应 RLS 与验收；不在本次添加该变体。

现有 017 RR 的 single/batch consumption 与 058/060 签名/行为不变，保留其既有 snapshot/fresh-decision 契约；**不能宣称它们因此获得同一使用区间撤回保证**。本次新入口只服务已单独准入的受保护使用，D6 不据此关闭整条 consumption/retrieval 工作线。

### 3.3 FORCE RLS 与家庭锁可见性（明确拟定 SQL 范围）

新迁移唯一 proposed path：`db/migrations/072_professional_publication_use_guard.sql`，owner **017**。不改 051/058/060 或其他历史迁移，不新增表、ledger、资格 registry、数据库业务角色或 application UPDATE grant。

在现有 `xiaoshuyin_migrator` NOBYPASSRLS 受控函数模式下，拟定固定 `app.guard_professional_publication_use(...)`：

- `SECURITY DEFINER / VOLATILE / search_path = pg_catalog, pg_temp`，所有对象 schema qualified；OWNER 为既有 migrator，撤 PUBLIC execute，仅 app 获得这个固定入口 execute。禁止 dynamic SQL、任意 SQL/callback 执行、返回 publication/Staff inventory，函数仅返回一次 exact binding 的 validity/deadline。
- 有限 purpose 仅 `FAMILY_MANAGEMENT`（016 CASE_READ）与 `PROFESSIONAL_KNOWLEDGE_CONSUMPTION`（已合法准入的 Knowledge use），函数保留 caller identity/purpose；不调用 setProfessionalReleaseReviewerContext，不修改成 reviewer。
- 增加 **仅 TO migrator** 的 publication SELECT/UPDATE-lock RLS。USING 限 runtime session、上述用途、非空真实 actor/family、PUBLISHED/CURRENT/VALID 与当前有效期；固定函数再独立核对 Case 归属/当前 actor 实际可读关系、exact ID/revision/hash/proof/scope。消费用途保留 Family Manager 限制；016 FAMILY_MANAGEMENT 复用 CASE_READ 的权限语义，不能套用 058 的 creator-only 条件缩窄 016。
- PostgreSQL row-lock SELECT 需要 UPDATE policy visibility；只添加 SELECT policy 不够。UPDATE-lock permissive policy 的 WITH CHECK 为 false，另加 **TO migrator 的 restrictive UPDATE policy**，使上述两个家庭用途 WITH CHECK 必为 false（其他用途保持原准入）。这保证它仅可 SELECT 锁行，不能借 OR 合成策略真的修改专业版本。app 角色的 professional UPDATE policies/grants 完全不扩大。
- 为 `FAMILY_MANAGEMENT` 提供仅 TO migrator 的 evidence/Staff **SELECT-only** visibility，按已有 058 exact evidence→assignment Account/Person tuple、GLOBAL PROFESSIONAL_REVIEW 及 semantic hash 绑定；不向 app 开放 raw reviewer read。复用现有 accounts migrator read 与 public Case/Family 关系权限，若真实 FORCE RLS 下任何必需关系不可见，只补该实际关系的有限 SELECT policy；不可用 USING(true) 或关闭 FORCE RLS解决。
- 固定函数在锁前后验证请求 tuple 等于服务端授权 actor，检查 account/person/family/case 实际关系，未知/hidden/multiple evidence 统一负例。自定义 GUC 是策略选择器，**不是认证**；只有认证入口与现有 identity/family wrapper 能提供合法调用，HTTP 不接收 SQL/provider 参数。直接手设 GUC 的管理员测试不算业务授权正例。
- 实施必须逐表检查 role membership、table grants、FORCE RLS、policy OR/AND 合成、函数 ACL 与嵌套 SECURITY DEFINER 的实际 current_user。若 existing Case authorization 不能在这个窄函数中精确复用并独立验证，停止接线，返回具体 RLS 设计冲突，不扩家长 UPDATE 或假装 SQL 已认证。

以上 policy/函数是设计候选，尚无 PG18 验证；尤其不得把隔离管理员 SHARE 原型当成这个 definer 路径已成立。这是 T1708 的 RED/GREEN 与 T1709 验收义务，不是第一组规划阻塞；只有实施发现真实授权语义无法表达、必须扩权或改 Authority 时才停止并回规划。

### 3.3A 第一组 helper 的可冻结 API / RC snapshot 契约

第一组仅内部 publication/Staff guard，不要求 016 新字段或接口先存在。在现有 017 service/repository 中提供 server-only `withInternalPublicationUse(tx, exactBinding, localUse)` 或等义封装，明确它**不验证或签发独立 qualification/proof source Authority**，不得称为 production professional approval。参数来自服务端已经授权的家庭/Case 与 exact publication witness，不接收 HTTP 声称的审批状态。

API 必须提供以下可测试语义，不能只声明“SQL 是 VOLATILE 所以足够”：

1. 同一 checked-out client / RC Tx，先一次顶层 `tx.query(固定锁命令, exactBinding)` 取得 actor/reviewer try locks 与 version SHARE NOWAIT。锁阶段成功仅说明锁区间建立，不执行 localUse、不返回专业有效批准。
2. 前一命令完成后，再一次**独立顶层 `tx.query(固定验证命令, 同一 exactBinding)`** 用新的 RC statement snapshot 验证当前 publication/evidence、Staff/Account、tuple/scope 与 clock。两阶段属于同一窄 guard 模块，072 可包含必要的固定 lock/validate SQL routines；权限、身份和用途限制均按 §3.3 执行，不增加 ledger/可迁移 token。不得用单条 SELECT/CTE 调用锁函数再读取 Staff、不得将上一条语句读出的 Staff 当最终验证。
3. repository helper 不暴露可脱离 Tx 的“有效回执”；service 只在独立验证命令正例且 deadline 未过后调用同 Tx 的 localUse，最终 clock fence/原子回滚仍保留。原始 SQL validity 不是生产资格/批准，也不是 HTTP capability；后组须先满足独立来源合同再调用内部 helper。
4. T1708/T1709 测试必须能观测两个顶层 SQL statement 的顺序：在 LOCK 命令开始前已有的 committed revoke/Disable，最终 VALIDATE 必须看到并拒绝；锁取得后 mutation 必须实际等待。同时用查询序列断言拒绝把锁/STAFF读合并成单语句的回归。未验证则实现 NOT VERIFIED，不得把规划 PASS 当 GREEN。

这一明确化属于 PKU-02 已要求的“fresh separate RC statement”，不新增专业语义或未登记生产路径；017 Plan 已通过本文件 §3 引用该契约。

### 3.4 mutation 覆盖矩阵

| 现有路径 | 串行化依据 / 必测内容 |
|---|---|
| create candidate、edit candidate、record review | candidate INSERT 不生成可用发布；candidate/review UPDATE 与同一 version SHARE 冲突；051 review 保留原可信提交。 |
| create successor | repository 先 UPDATE predecessor revision，再插 candidate；predecessor SHARE 应阻止这个变更，释放后旧 revision 拒绝；创建 successor 不自动批准。 |
| release、051/private release、supersede predecessor | candidate release 与旧 predecessor supersede 都是 version UPDATE；需分别验证 target/predecessor 锁，原子 evidence/audit/CAS/051 不变，不能遗漏 release 尾部的 predecessor UPDATE。 |
| retire | version UPDATE；reader-first 实际等待，retire-first 新 guard 不读取 facts；等待中不响应“撤回已生效”。 |
| dependency impact、review NEEDS_REVIEW、VALID→INVALID/UNKNOWN、允许的 EXPIRED 状态写入 | 全部同一 row UPDATE，SHARE 冲突；changed=false 不生成新的有效批准。物理更新不能绕过既有 triggers。 |
| approval/source/review evidence | 现有 append-only/可信写入；不得改旧 proof，映射多匹配或旧 proof 被独立 source 撤回仍拒绝。内部 evidence 不包含独立 source 的即时撤回保证。 |
| 029 grant/revoke、021 的直接 Staff mutations、Account status Disable/re-enable | `AUTH_ACCOUNT` 与新 reader try lock 协调；含 operator==family actor、reviewer==actor、actor/reviewer 交叉与第三事务。保留 no-self-escalation/审计。032 ACTIVE predicate 不替代上述协议。 |
| 016 definition retirement/supersession/package/Case/Formulation/Consent/Participation | 复用原 owner 的本地锁，在 guard 前取完；publication lock 不替代 definition chain、Scene inclusion、数据用途授权或 Safety。 |
| wall-clock expiry、外部 qualification/proof source revoke | 时间不等待数据库锁，最终 fence 必须拒绝过期；外部撤回只有真实 protected-use 合同接线后才有正例保证。 |

不对所有 mutation 广加新全局锁，不改 029 拓扑，不声称修复既有写者之间其他死锁。若此矩阵发现实际必要路径不受现有 row/Account 锁覆盖，仅停该依赖并回规划，不能漏测后宣称覆盖全部。

### 3.5 资产映射与端口交接

- `professionalContentPackageRef`：仅能复用能表示的 exact asset/version/hash/kind/package。EXAMPLES 与 FAQ 必须分别映射；D42 原稿保留但冲突段落不启用，改变消费字节须新发布 identity/hash。不能用排除前 candidate 的 hash 发布排除后内容；没有部分发布能力时整项保持 unavailable。
- `interventionDefinitionRef`：能表示 definitionId/version/hash 的绑定，不等于批准了 definition 全部 semantics。需核对 Knowledge content/source/semantic binding 与 016 sourceRefs/approvalScope/Scene inclusion 的真实覆盖，明确两种 hash 的含义，不把数值 version 强转成 semanticVersion 猜测对应关系。
- 唯一映射从真实发布记录或其已审核的 exact 内容绑定取得；不另建批准账本。既有 scope/evidence 不可表达该批准时，报具体字段冲突、暂缓该资产，不合成映射。
- 016 provider 增加 server-only、默认 unavailable 的 `withProtectedUse(tx, exactRequest, localUse)` 或等价窄方法。localUse 只能在 qualification/proof source 受保护状态与内部 guard 同时成立后执行；resolve/revalidate 留作发现/预览，不能授权 facts read。proof account/person tuple 从 exact witness 和独立 source 绑定，不由现有 016 缺失字段推猜。
- qualification port 与 proof-source port 各独立验证 real identity/scope/window/current/revoke。缓存 evidence/一次 resolve response 不实现它们；内部 guard 只保护 publication/Staff。没有真实来源时组合方法不调用 callback。
- D6 只组合已授权 provider；016 原执行线在 Owner 后续交接后将 #320 的 authorization/control refresh、resolveFacts、最终 evaluator/必要 audit 纳入同一 Tx 区间。无新增阻塞锁/网络 await，保留无条件零 facts read、未知不放行与非枚举行为。

### 3.6 本次冻结的分组边界

- **G1（本次 Audit 1 PASS / 可 Planning Freeze）**：017 PKU-01–04 中内部 exact witness、RC guard/repository/service helper、合成正常可信发布及内部 mutation/时间/回滚机制测试，任务 T1707–T1709。072 准入为实施前置；生产文件仅 072、现有 `professional-knowledge-repository.ts` 与 `services/professional-knowledge.ts`，必要测试为本计划指定的 guard integration suite 与已有正常可信发布/权限回归。没有 source key/真实审批记录时测试仅用隔离受控 test source 和 test signing provisioning，生产 defaults 不变。
- **G2（本次不冻结实施）**：016 protected-use port、#320 facts/evaluator 接线、D6 T011 真实 provider composition、D42 实际发布/路由、任何新增真实 source adapter。取得实际依赖后独立收敛相应 artifacts 并交原 writer；本次不要求修改 016 spec/tasks/field，不将其未完成当作 G1 blocker。
- G1 helper 的 localUse 是技术机制 callback；合法身份/家庭授权仍真实执行，合成的是专业发布输入。它不承担最终家庭专业判断、资格源或真实 proof source 的业务发布责任。

## 4. 精确文件与 ownership 准入准备

下面是必要/条件必要路径，不是 caller-selected ownership grant。真实实施只能使用届时 Main registry 的 longest-match 结果；本文件不修改 registry。

| 路径 | 实际 Main owner / 本次责任 |
|---|---|
| `db/migrations/072_professional_publication_use_guard.sql` | **当前无 owner**；Mode B PR1 拟仅登记 EXACT→017，Owner 合入并 post-merge 核验前不可实施。 |
| `packages/domain/src/professional-knowledge-repository.ts` | EXACT 017；固定 SQL 参数/回执 helper，不新增 SQL owner。 |
| `apps/server/api/src/services/professional-knowledge.ts` | SHARED 017/D6；017 写内部 guard 包装，D6 组合独立来源；指定唯一 writer，禁止并行覆盖。 |
| `apps/server/api/src/services/intervention-professional-authority.ts` | PREFIX intervention-service→016；016 写受保护使用 port 与默认 unavailable；D6 不跨写。 |
| `apps/server/api/src/app.ts` | SHARED 包含 D6，**不包含 017**；仅必要的 D6 composition，真实记录不到位不改为可用。 |
| `apps/server/api/src/services/professional-knowledge-consumption.ts` | SHARED 017/024，**不包含 D6**；非首组必改，不在本次重写 RR batch。 |
| `packages/domain/src/professional-knowledge.ts` | EXACT 017；仅真实 exact mapping 类型确需变化才改，首组可使用已有类型。 |
| `apps/server/api/src/services/intervention-eligibility.ts` | EXACT SHARED 016/phase4；#320 原 writer 的后续接线，不是本轮改动授权。 |
| `packages/domain/src/intervention-eligibility.ts`、`tests/integration/intervention-eligibility-snapshot.test.ts` | #320 保留路径；不新开实现线修改。 |
| `tests/professional-publication-use-guard.integration.test.ts` | 拟新精确机制测试；feature/task 绑定 017，不能测试中建立生产 authority。 |
| `tests/integration/intervention-professional-authority.test.ts` | 016 port/default/mapping 机制回归。 |

不需要新增 helper 文件、修改 `db/tx.ts` 或 `db/drizzle-tx.ts`：现有 wrapper 默认 RC、同连接、身份匹配及回滚/坏连接销毁足够。后者 registry 未授予 016/017/D6；不能借本计划顺手扩权。Scene binding 实际发布、D42 路由接线及真实记录 adapter 的新增文件只有定位实际来源后再列有限路径，不提前登记空泛目录。

迁移竞争本次独立只读核对：registry 最大登记 071；`gh pr list` 的 9 个 OPEN PR 全部通过 pulls/files API 获取完整文件集，并检查 rename previous_filename。#345/#344/#343/#339/#336/#335/#334/#320/#239 文件数分别 32/5/6/16/1/3/3/4/6；没有 072 任一端点；仅 #239/#345 含 `054_phase4_caregiver_checkin.sql`。#320 Head 与请求一致。**072 仍只是 proposed，不是已保留编号**；PR1 合入及实施开工前刷新竞争检查。

## 5. Requirements-quality Checklist

- [x] 四 Authority 相关边界与 D6/016/017 现行 requirements 已追溯，产品语义无新增；professional input、内部生命周期与授权分别表述。
- [x] 有限 Phase/路径/owner；不修改 Authority，不创建 qualification/CMS/第二 ledger，不扩大家庭 UPDATE。
- [x] 已识别 version↔reviewer 阻塞环及 RR stale Staff；给出 RC + 全部新增锁 try/NOWAIT 的替代，要求新阻塞锁零增加。
- [x] 已列全部既有专业 mutation 类别、row/Account/clock/外部来源的不同保证边界。
- [x] facts 零读取负例、exact 映射、多匹配/漂移、失效/崩溃/partial write 与真实 app-role 验收明确。
- [x] Planning AI 1 已将 PKU-01–04/T1707–T1709 与 D6-09/T011 收敛进现有 spec/plan/tasks/checklists；G1 与后组分离，旧 RR/no-Staff-lock 合同不变。
- [x] G1 规划已规定 SQL policy composition、Case授权、ACL、普通 app RED/GREEN 与分顶层语句 RC helper 契约；实际验证留待获准后实施，不把 admin probe 当替代。
- [ ] 072 有限 ownership admission 合入 Main 生效；无实际 implementation authorization。
- [ ] 真实 qualification/proof source 入口尚未收到，记录现状即可；只阻塞后组真实接线/发布，不阻塞 G1 Planning Freeze，不重复向 Owner 提单。
- [x] 当前未提交 planning candidate 内容 hash 已绑定并完成 G1 Audit 1；可据此记录 scoped Planning Freeze。提交后需记录候选 Head/本文件最终 Blob，纯记录绑定不是新的实施或专业授权。

## 6. Tasks（依赖顺序；全部未实施、不得勾完成）

每项须交付 exact tested Head/Tree、完整命令输出、实际断言和对应证据文件；最终任务 provenance 另绑定真实合入 implementation PR/head/changed files/VERIFY digest。不能复用本文件为实现 PASS。

以下 IPU-T* 是详细义务索引，不要求全体在 G1 实施。G1 对应现行 T1707（规划/准入/授权）、T1708（IPU-T03/T04）、T1709（IPU-T06/T07/T09 的内部部分）；IPU-T05/T08 及所有真实 source 正例属于 G2。规划审查通过不勾选任何 implementation task。

- [ ] IPU-T01：Planning AI 1 在原 D6/016/017 范围收敛上述必要 requirements、RC-only 新入口、有限任务与 negative scope，复核 Spec Freeze；Planning AI 2 复审 exact blobs 并完成 Planning Freeze。 [REQ:D6-03,D6-04,D6-05,016:FR-011,016:FR-036,017:T1703,IPU-01,IPU-03] [VERIFY:ARTIFACT exact feature spec/plan/checklist/tasks/contracts blob table and PR stage records; no unresolved scope or acceptance conflict]
- [ ] IPU-T02：独立 Mode B PR1 仅有限路径 admission（072→017）与规划，刷新完整 OPEN PR files/registry、实际 diff/rename 竞争；Owner 经正式治理/CI 合入，post-merge 核验，然后取得明确内部机制开发授权。 [REQ:017:T1706,016:FR-064,IPU-05] [VERIFY:REGISTRY longest-match exact 072 owner on merged Main; complete competing-file inventory; exact-head governance CI and post-merge evidence; Owner development authorization record]
- [ ] IPU-T03：先 RED：独立 PG18 库、真实 app NOBYPASSRLS session/合法 authenticated Family scope，正常路径创建合成 candidate→review→051 release，证明现有接口缺锁；加入新 guard 预期 tests。不要把直接 admin INSERT 或手设 GUC 作为授权正例。 [REQ:017:T1703,017:T1704,IPU-01,IPU-03,IPU-05] [VERIFY:TEST tests/professional-publication-use-guard.integration.test.ts; RED output distinguishes existing weakness from missing implementation; fixture test-only and production-import guard]
- [ ] IPU-T04：仅 017 实施 072 和 repository/internal-service helper，固定 RC SQL 守卫、SHARE NOWAIT、actor/reviewer AUTH_ACCOUNT try、锁后新 statement、deadline/回滚；普通 app 不能 UPDATE、切 reviewer、访问 Staff inventory。 [REQ:V1-C34,V1-C35,V1-D42,V1-X01,017:T1703,017:T1704,IPU-02,IPU-03,IPU-04,IPU-05] [VERIFY:TEST tests/professional-publication-use-guard.integration.test.ts; real app-role GREEN; zero UPDATE/Staff listing; FORCE RLS/ACL/policy composition catalog evidence; RR rejected; no new blocking advisory lock or SKIP LOCKED]
- [ ] IPU-T05：016 增加 protected-use port/default unavailable 与唯一映射；D6/017 按实际 ownership 组合独立 qualification/proof source 和内部 publication guard。仅 test source 可证明机制，production source 缺失不调用 callback。 [REQ:D6-03,D6-04,D6-05,016:FR-013,016:FR-016,016:FR-018,016:FR-025,016:FR-062,IPU-01,IPU-02,IPU-07] [VERIFY:TEST tests/integration/intervention-professional-authority.test.ts and tests/professional-publication-use-guard.integration.test.ts; exact and ambiguous mapping cases; scope/hash/source/reviewer mismatch; independent source unavailable/invalid; no snapshot-derived qualification or approval]
- [ ] IPU-T06：实测 mutation 覆盖与全部双向/三方顺序；reader-first 查询 pg_blocking_pids 证实 writer 等待，withdraw-first zero facts callback；包括 successor predecessor/release tail/dependency impact、Staff直接 mutation/029 revoke、Account status、交叉 A/B actor/reviewer。新增锁冲突整笔回滚，不等待、不伪装永久 prohibition。 [REQ:017:T1705,016:FR-023,016:FR-057,IPU-03,IPU-04,IPU-08] [VERIFY:TEST tests/professional-publication-use-guard.integration.test.ts; barrier-controlled multi-connection evidence for every matrix row and both orders; lock timeout/deadlock controls; atomic audit/idempotency assertions]
- [ ] IPU-T07：验证读取前/读取后/evaluator与写入尾部的 wall-clock 最早期限、provider超时、数据库异常、连接销毁/崩溃、旧回执跨事务重放；真实资格/独立 proof source 撤回正例单列 NOT VERIFIED，直到实际合同与环境可测试。 [REQ:D6-03,D6-04,016:FR-024,016:FR-058,IPU-04,IPU-07,IPU-08] [VERIFY:TEST tests/professional-publication-use-guard.integration.test.ts; clock_timestamp deadlines and zero partial writes/audits; rollback/crash/replay evidence; separate REAL_SOURCE verification status]
- [ ] IPU-T08：上游机制交付后，由 Owner 明确授权并交回 #320 原 writer 接线；所有 family owner locks/gates 在 guard 前，facts与最终判断在同一 protected Tx，后续无新阻塞锁/网络；exact candidate 新 Audit 2 与正式 CI 仍必需。当前不执行。 [REQ:016:FR-036,016:FR-040,016:FR-041,016:FR-043,016:FR-047,016:FR-049,IPU-06,IPU-08] [VERIFY:TEST tests/integration/intervention-eligibility-snapshot.test.ts; exact #320 successor candidate proof/read/control races and no-condition zero-read; original-writer handoff and independent Audit 2 record]
- [ ] IPU-T09：收敛、fresh/upgrade/replay/checksum、指定 016/017/Staff/D6 回归与完整规定验证；输出 technical delivery/task provenance/production approval 三种独立状态。 [REQ:017:T1706,D6-03,D6-04,D6-05,IPU-05,IPU-08] [VERIFY:COMMAND node scripts/db-migrate.mjs; node scripts/db-evidence.mjs; node scripts/typecheck-all.mjs; node scripts/guard-static.mjs; node scripts/verify-all.mjs; node .specify/scripts/validate-governance.mjs; exact required CI with actual output/run identity and fresh/upgrade/replay test artifacts]

实施测试使用冻结 Node 26.13.0、PostgreSQL 18、仓库真实迁移与隔离库，不停止其他工作线容器。定向回归至少包括 professional trusted-commit/release/consumption/bounded-remediation、Staff control、intervention authority/snapshot、D6 production composition 与 RLS/migration suites。运行资源失败报告 BLOCKED/NOT VERIFIED，不改断言或降低测试。

## 7. 跨 artifact analysis

| 发现 | 严重度 / 收敛要求 |
|---|---|
| 提案 §2 原阻塞式 reviewer 描述有 version↔Account 环风险。 | PLANNING RESOLVED：017 PKU-02、D6 Plan 与本文件明确所有新增锁 try/NOWAIT；旧提案作为来源观察，不覆盖新冻结协议。实测仍为 T1709。 |
| 017 老 RR/no Staff locks 与新增严格区间不同。 | PLANNING RESOLVED：spec/plan/checklist 均明确 additive RC-only、058/060/旧 RR 不变；无静默替换。 |
| row-lock UPDATE RLS visibility 尚未实现。 | IMPLEMENTATION ACCEPTANCE：PKU-03/T1708 明确 owner-only lock visibility/restrictive no-write；必须 RED/GREEN，不因 SQL 尚不存在阻塞 Audit 1。 |
| helper 必须锁后新 RC snapshot，不能单 statement 混合锁与 STAFF读。 | PLANNING RESOLVED：PKU-02 + §3.3A 固定两次顶层 SQL 调用契约；query序列与 revoke-before/after barriers 为 T1708/T1709 必测，不能只靠 VOLATILE 口头说明。 |
| 016 port 字段/真实资产到 interface 映射未解决。 | G2 DEFERRED：第一组内部 helper 不依赖 016 新字段；未宣称自动互通，后组归原 writer 收敛，不构成 G1 blocker。 |
| D6 pending/source-first 与机制准备混杂。 | PLANNING RESOLVED：D6-09/T011/Tasks 显式区分历史已交付、内部合成机制与真实 source production gate；G1 不重复全部 D6。 |
| D42 actual 新候选与完整 FAQ 的边界。 | PREPARATION ONLY：脚本仅扣 EX2 一句、暂缓 FAQ 两个回答，保留4 examples/15 topic及问题身份；candidate v2 两个新 hash，heldFaqAnswers=2、faqAcceptance=NOT_COMPLETE_WHILE_ANSWERS_HELD、approvalRecords=null/release NOT_EXECUTED。无新专业意见/原稿修改，非 G1 发布验收。 |
| registry 候选 EXACT 072→017 尚未生效。 | ADMISSION GATE：独立 JSON 比对只有一条新增、无旧规则改删、无生产代码/Authority delta；Owner 合入与post-merge核验/代码授权前禁止实施，不是 G1 Planning Freeze blocker。 |
| probe 无合法业务正例，回归 IPC/137 失败。 | IMPLEMENTATION NOT VERIFIED：只作机制缺口证据，不能取代 T1708/T1709；不与规划内容通过混为一谈。 |

需求覆盖：IPU-01/02→T03/T05，03/04→T04/T06/T07，05→T02/T04/T09，06→T08，07→T05/T07，08→T06–T09；没有以 fixture 替代真实验收的孤儿任务。资格和 proof source 的真实来源缺失是发布/技术接入依赖，不登记成专业原稿缺口。

## 8. 独立 Audit 1 意见与 Owner 下一步

**独立复审 verdict：Audit 1 PASS，范围仅 G1。** 当前实际 017/D6 增补可满足第一组 Plan/Checklist/Tasks/Analyze/Planning Freeze：现有 Authority 可追溯、技术协议有界、不同顶层 SQL 的 RC snapshot契约明确、权限/锁/RLS/异常验证分配到先 RED 的实施任务、sole writer=017、旧 RR/016/#320 无语义修改。没有剩余必须先裁决的 G1 产品/架构/接口/锁序 blocker。未实现的 SQL/RLS/机制与缺失真实 source 不得伪列为规划先决验收。

这不是降低验收：T1708/T1709 仍须真实 app 身份与家庭授权、正常可信发布合成输入、完整 mutation/barrier/时间/回滚/ACL/RLS RED/GREEN、exact-head CI、新独立 Audit 2。实施若发现必须扩权/改 Authority或无法满足不同语句快照，应停在最小安全点回相应规划 gate，不能修改断言求 PASS。

**状态分开记录：** G1 Planning Freeze 内容审查 **PASS / 可按精确 hash 记录**；Mode B admission **未合入、未生效**；Owner development authorization **未给出**；implementation **NOT IMPLEMENTED / NOT VERIFIED**；G2 freeze/实际来源 **未覆盖**；真实资格/proof source撤回与专业生产许可 **BLOCKED**；#320 原 Head/合并门禁 **不变**。

主会话下一步仅完成规划 PR 的 exact Head/Blob stage binding、Owner 准入合入/生效核验与单独机制开发授权。无需再请 Owner 选择 await/锁细节，也不重复资格记录提单；已选择既有入口但地址未到仅保持状态记录。D42 v2 草稿保持 unapproved/not registered，FAQ 两回答 held 时不宣称完整或发布。

stage record 绑定上表候选内容及本文件最终 Git Blob（不在文件内自引用其 hash）；提交后重新核对内容是否相同并记录真实 candidate Head。Planning Freeze 只覆盖 G1；D6-09/T011 的后组边界是审查输入，不等于后组实施已冻结。其他会话 B03 delta、后续016port/#320、真实 source adapter/发布均不在 verdict 范围内。实质变化回对应 freeze/audit gate；纯提交身份绑定不要求未获准 SQL 先存在。

本轮 fresh 验证：`node .specify/scripts/validate-governance.mjs` 实际退出 0，输出 `Spec governance validation PASS`；本文件本地链接、无尾随空白、9 项任务 REQ/VERIFY 及上表 017/D6/registry 当前候选 hash 一致性检查通过。`node specs/phase5-d6-real-external-authority-content/contracts/validate-phone-contract-publication-candidate.mjs` 实际退出 0，证明 v1 provenance/v2 disposition、4 examples/15 topics 身份不变、2 answers held、无 approval/release；v2 EXAMPLES hash=`48543026a90ae95e617eb8a7cf0b6a8ed78790ee8bcc134a92edd5ff035d0185`，FAQ hash=`4395f5230763da15598d72695d08addb6a263adc623dd06c824f576acd84dac8`。这些是文档/离线准备证据，不是 SQL、业务 E2E、implementation CI 或专业发布验收；G1 Planning Freeze 内容 PASS 来自以上独立规划审查，不来自脚本代替审查。其他会话文件保持原样，本 Planning AI 2 仅修改本文件。
