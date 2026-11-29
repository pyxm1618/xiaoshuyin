# Implementation Plan: Slice 25 — Candidate B 词法混合检索基础

**Feature**: [025 冻结规格](spec.md)
**Date**: 2026-11-29
**V1 Phase**: Phase 3 — 专业知识与 AI
**状态**: Plan AI 2 候选，待独立 Audit 1。集成规划冻结待 024 可审核实物
**规划基线**: main e6c24f6776b41f201a83e03c047bf88e8c5da8c5。冻结规格提交 2290c537de4f03c9d70543e54d77967b993660d2，blob 4f8c8d3631403f4138d5d5e62e5b1e5fd24cac35。

## Upstream Traceability

| 合同 | 冻结规格 / 本计划 |
|---|---|
| 总产品需求 §25、总体技术架构 §11.1/§11.4–11.5/§19A.2、V1-X01/C34/C37 | 专业来源、发布及排除规则由现有 owner 保留。FR-001、FR-007，V01/V05/V08。 |
| V1-C20–C22/C25/C39/C41，V1 技术设计 §9/§9.1/§13.4/§32.13 | 同轮同准入全集、RLS 和端口调用前门禁。FR-001、FR-004、FR-005，V01/V04/V05/V06。 |
| V1-C03/C24/C27/C28/X11/X14，V1 技术设计 §4.2/§13/§20/§32/§38 Phase 3/§40 | 受限技术排名、真实证据、失败及未知保持，正式 Gold 与生产不在本切片。FR-002–007，V02–V08。 |

## Summary

在现有模块化 API 服务内实现两个可独立复用的机制。一个函数将两支已验证的名次合并，另一个通过现有 PG 客户端仅排序已经准入的 chunk 全集。分别用纯函数和真实 PostgreSQL 测试证明机制。各自通过前置准入后可先行，两个任务无共享可写路径。完整 Candidate B 以 024 已审计合入的同轮资格、确切版本/chunk 和重排前 dense 排名接缝为上游。集成门之前只锁验证要求，集成接口、实现落点和固定验证入口的实际调用等实物出现后作定向重新冻结和确切提交审阅。

## Technical Baseline

**Runtime / Language**: Node.js 26.13.0、ESM、TypeScript、现有 Fastify 5 模块化服务。
**Dependencies**: 现有 node-postgres，020/023 已公开端口和现有 PostgreSQL FTS。不增加依赖、环境变量要求、服务或 API。
**Storage / Migration**: PG18，pgvector。PG18 隔离数据库使用已验证的 pg_jieba 测试环境、授权字典与配置。无新增业务表、索引、迁移或 schema 导出。仅消费 024 维护的派生数据。
**Testing / Eval**: Vitest 确定性、真库与安全边界验证。正式 Promptfoo / Gold 与候选质量比较由批准路径处理。
**Deployment target**: 仅受控 Stage A 技术证据。目标运行阶段的兼容性与切换由其 release gate 确认。独立 PG Vitest 命令拥有并清理本轮 Docker 资源，不使用开发共享数据库或添加正式环境变量。

### 远端核对和范围

- 四 Authority blob 与冻结 Spec 相同。cb77a57 至 b3a056c 只变实现路径登记。b3a056c 至 e6c24f6 只变 CI，#182 已合入 scratch pgvector 初始化。#186 唯一改动是原始 Spec，审阅和证据保留在 #186。写计划前远端无其他 025 分支。前端 main c707f95，#26 前端治理、#29 微信传输／窄屏与探针、#30 FE-002 规格均与 025 私有链无共享路径。
- 016/017 #57/#58 与后续修复已合入，保留权威。Digital Use v1 knowledge refs 为空。批准的 Professional Reviewer / Legal Authority 当前缺席。018 reconciled planning head 5754953 的 T1801 仍因真实语料／评审者受阻，未见已发布 Gold。021 #168 仍 OPEN，真实 sparse 凭证受阻。两者均不阻挡 025 机制测试。
- 019 #110/#111 已合入 PG18 及 pgvector 测试基础，普通 Stage A compose 为 pinned pgvector 镜像，未观察到 pg_jieba preload/字典配置。022 #149 合入测试构建和探针，开发者报告在 aa57d7f 有词法运行 PASS。最终 PR head 9567250，PR 正文仍记独立 Audit 2 pending，可见评审不足以证明最终 exact-head Audit 2。复用固定构建、测试字典及出处，重新验证本轮可用范围和实际环境，不继承 readiness/Audit PASS。022 查询只证明 literal match，按 doc_id 排序。其 runner 绑定 022 clean head 和路径，不充作 025 测试。
- 020 #142/#153 已合入公开端口，020 的 T011 仍未提供真实证明。#175 的 native text_index 修复在所核基线仍 OPEN。只将当前、已审计合入且符合本轮 document/query 批量对应合同的端口纳入集成。修复未实证兼容时阻断受影响的真实调用或集成。023 #172 已合入，正文记录 exact head 97d65ec 的 Audit 2 PASS，公共调用可供合规消费，仍需本轮真实提供者证据，未知不可变模型修订保持未知。
- 024 #170/#171 已合入规划及所有权，尚无生产接缝。#183 所核 head 6214c53（基线 e6c24f6）仅改 Plan/Tasks，包括 T2403 Scene-bound 查询和迁移与验证校正。它描述内部准入、排名和 C 的最终返回，没有 025 可消费的已合入接口。#179 改 Intervention/Scene，#162/#184 触及迁移夹具，#159/#161 涉及 Authority。只在实际合入影响本计划条件时重新核查。不构造跨线合并依赖。

## Constitution Check

- [x] Spec、canonical A/010xx、版本边界和冻结技术栈均按 Authority。
- [x] RRF、词法与资格门确定性，授权、同意、RLS、Compliance、Safety 有明确执行归属。
- [x] 定义版本、来源、错误/未知、重放、并发和真实/模拟证据的处理。
- [x] FR/AS/SC 均有验证条目和任务。集成路径与上游接缝进入 V04 前停止，任何勾选均为计划设计复核。

## Design

### 1. 可独立验证的词法机制

025 私有词法模块只对已完整准入的稳定 ID/原始 chunk 文本绑定列表及同一 Query 排名。调用参数按已有 node-postgres 客户端，运行在调用方已验证并持有的事务内。机制入口为 rankLexical(client, query, admittedChunks, expectedDictionary)，client 仅需现有 PoolClient 的 query 能力，admittedChunks 为只读 {chunkId, text} 列表，expectedDictionary 是环境已核验的非空实际字典设置，从受控配置取得。模块不创建连接、不解析身份或接收 public 请求。T2504 以前仅通过隔离测试使用。只有后续受审集成调用者可从真实 024 同轮绑定构造列表。上游无法在受控事务/同轮规则下提供原文、全集或绑定时停止。输入保留完整身份，排序结果只返回原 ID、有限技术分数及连续名次。同支重复、空白文本/ID、畸形或越界返回视为无效。数据库/配置失败直接交由集成结果分类。

采用现有参数绑定 SQL 和物化 admitted relation。仅将本轮受控、已验证完整的 ID 与正文平行数组绑定为行，检查身份与文本到行的一一对应后才评分。使用同一确认有效的 public.jiebacfg 对 chunk 运行 to_tsvector，对原 Query 运行 plainto_tsquery，以 @@ 确定匹配。对匹配用 ts_rank_cd(..., 0) 降序，平局用 PostgreSQL COLLATE "C" 按原稳定 ID UTF-8 字节升序。固定词法窗口 20，连续名次从 1 起。拒绝空白 Query。非空 Query 产生空 tsquery 或无匹配时，保留真实执行及其零结果状态。空全集由集成权威先独立验证，字典缺失或读库异常不生成空成功。仅使用同轮已核验的 pg_jieba extension、配置、活跃字典和版本。独立夹具快照记录镜像 digest、扩展/配置、已加载字典名与实际字节摘要以及差异词探针。配置/字典由有权的隔离环境准备者验证，应用角色无 DDL 或提升权限。开始词法查询前在同事务检查 pg_jieba 已注册、public.jiebacfg 存在、current_setting('pg_jieba.user_dict', true) 与绑定的字典设置一致。设置名一致只证明配置绑定，实际文件字节和差异词仍须实证。实际运行时可重新检查的配置及部署绑定须由集成计划对照实物选定。词法不先用 dense Top K 限定输入。

独立 PG 测试使用 022 Dockerfile 构建上下文，沿用批准的 vector bootstrap。只允许隔离库 setup 管理角色安装 pg_jieba 与准备词典/夹具。应用角色用现有 xiaoshuyin_app，记录与 setup/migrator 角色分离，以及 NOSUPERUSER、NOBYPASSRLS、非受保护 schema owner 和无 schema CREATE。通过实际权限事实及无破坏性负例证明该角色不能在受保护 schema 创建对象。该机制对传入数组执行查询，能证明未列入输入的行不参与排行及角色无生产 DDL 权限。受保护业务表上的真实 FORCE RLS、错误 actor 隔离和权威准入由 T2505 在上游实物上证明。

确认正向运行的同一个隔离数据库中 pg_extension 实际注册 pgvector（扩展名 vector）和 pg_jieba，并以 runtime 角色执行真实 vector distance 与词法排名。比较批准定稿中的差异词在原始字典和加载自定义字典时的实际 token/tsvector（沿用 022 指明的“手机使用合约”及 D02 作为固定探针），记录测试字典标识、字节 SHA-256 和从分词到查询可见的正向差异。用独立 SQL oracle 逐文档计算匹配与原始分数，在测试代码独立排序截断，预先声明至少一个非平局、一组平局、窗口外候选、高匹配但未准入的候选、合法零命中、错误字典绑定、数据库报错与无效输入。新增排名语料仅使用明确获准的非个人文本并记录 hash、来源、权限和预期。022 fixture 的本地技术用途不包含外发许可。

默认 `bunx vitest run tests/db/lexical-hybrid-lexical-rank.test.ts` 只运行无 Docker/网络副作用的输入、结果和配置防护测试。真实测试通过测试文件内的 `S25_LEXICAL_PG_VERIFY=1` 显式 opt-in；无 opt-in 时 Vitest 明示实际跳过，证据为 NOT_EVALUATED，仓库默认 G1 可正常跑全量且不增加 Docker 工作或改 600 秒限制。正向运行命令为 `S25_LEXICAL_PG_VERIFY=1 bunx vitest run tests/db/lexical-hybrid-lexical-rank.test.ts --pool=forks --minWorkers=1 --maxWorkers=1 --testTimeout=570000`。只启动测试专用、回环随机端口、唯一标识的资源。镜像构建最多 300 秒，启动合计最多 90 秒，SQL/探针合计最多 90 秒，清理保留 60 秒。对子进程和 DB 请求设置有限时限，启动成功即记录本轮精确资源 ID，finally 清理并核实；最多涉及一套正向实例与一套必要字典对照实例。已显式启用而缺 Docker／环境／权限时输出真实 BLOCKED 或 NOT_VERIFIED 并使正向验证命令非零，实测失败或清理失败则 FAIL。成功要求真实套件实际执行无跳过。测试每个执行阶段无模型、无共享 CI/compose、迁移、022 文件变更。

### 2. 可独立验证的 RRF

025 私有入口 fuseRankings(dense, lexical) 接收两份有界有序记录。每份含同一不透明的尝试绑定标识及只读 {chunkId, identityDigest, rank} 列表，每条均来自已验证的边界。输出保留 chunkId、identityDigest、两支可空名次及可复算的 RRF 分数，按融合顺序排列。拒绝两支空白或不匹配的尝试标识。每支必须从名次 1 开始，列表位置与名次一一对应，拒绝同支重复 ID、名次间隙、颠倒或超窗。跨支同 ID 且身份摘要完全一致是合法重叠，只保留一项和两支贡献。同 ID 身份、来源、版本证据不一致拒绝整轮。独立函数可以发现列表内间隙，没有权威全集证据时无法证明缺少尾部候选。T2505 使用真实 024 覆盖和两支独立执行证据验证尾部完整性。无全库访问、资格评估、数据库、供应商或 retry。等权 RRF 常数 60，贡献为 1/(60 + 一基名次)，缺席贡献为零。两支每支上限 20，融合提交上限 20，最终重排取至多 5。均为 B 的技术试验上限，须在 024 接口出现时确认能绑定可比较的真实 dense 窗口。比较有理数用小整数分子分母交叉相乘避免浮点伪平局，外显分数用于核验，精确平局按原 ID UTF-8 字节升序。先合一，再截取。AS-03 中已核验词法执行且零命中时，只使用真实 dense 贡献。上游状态由集成调用者正向校验，函数没有把失败转作空列表的 API。纯函数测试重叠／单支项、截断、同 ID 内容冲突、一基与缺项、完全平局、输入不被改写和手算 oracle。

### 3. 024 同轮接缝与最小集成门

T2504 只读，核对 current main 实际合入改动、独立 exact-head 审阅、现行路径和验证证据。确认输出来自一个可组合快照，提供已验证的 actor/purpose/Case 与 Consent/Compliance/Safety 边界、当前 Scene/Intervention 及 017 资格、精确版本/来源/内容/chunk 身份和文字、完整准入全集及覆盖、同一 query 的重排前 dense 排名与兼容配置。核查 024 已合入接缝可执行的授权和版本刷新方式，且允许 025 调用路径和足够证据证明 020 新逻辑调用前授权、受限重试和快照完整性。允许多个已审且合入的 024 交付组合。完整 C 的 live 收尾与 B 合用接缝可分别验证。024 私有文件、SQL 表、规划中的方法签名、C 已重排 Top Context 和 fixture 皆不构成接缝。若缺任何项，记录精确缺口，等待 024 正常交付或由 Owner 授权上游有限更改和审阅。025 不写 024/017/020/023。

实物满足后，先定向更新这三份规划，冻结真实接口、路径／ownership、调用时序、真库测试及 live 命令。以该新确切 head 重跑 Analyze 和独立 Audit 1，完成相应准入之后才启动集成。既有纯机制的精确参数与路径仅因实物不兼容且受审变更才修改。T2505 固定验证入口与 T2504/T2506 的证据路径仅给任务合同提供可追溯锚点，不提前准入写入，也不假设 024 的接口、目标运行路径或实际测试命令。定向规划 PR 保持本次准入版 T2501–T2507 的任务编号和 [REQ]/[VERIFY] 文本逐字一致，只在正文与表格中补齐已观察的接缝、实现路径、具体运行步骤和相应归属。发现任务合同需实质重开时暂停，向 Owner 报告现行历史来源约束。若需要新持久化、扩展生产部署、共享文件、绕开授权或改变 Authority，则暂停受影响集成。当前不批准任何集成生产/测试写路径。

### 4. 集成不变量和证据

- 权限边界：两支绑定同一 verified corpus、精确文本、Query/config 和尝试，所有资格在词法和 dense 各自打分前限定。不得用 caller IDs 授权。任何必须门禁未知、缺兼容向量、非空 dense 意外为空、ID/来源冲突或跨轮重放均失败关闭。明确授权范围和完整性均得到正证的空全集返回空。两支零结果、无重排，以计数证明。非空全集下允许真实词法零命中并输出正常 dense RRF，前提为本轮词法已实跑、参数和完整 dense 都证明。
- API / 合同：消费 020 与 023 的 index.ts，不导入 adapter 私有模块，不改 route/app/OpenAPI/FE。将唯一、有限且有效的融合结果按确定顺序提交恰好一次 023 逻辑操作。同 request 当轮对比精确 ID set、无重复、有效有限分数、连续名次、归一化降序和同分输入顺序，按名次截至 5。每项保留最小可授权来源/版本和分数信息。不得把 023 技术排名、未钉住的 provider revision 或未知成本呈现为生产结果。
- 外发与并发：在读排名、发起每次新的 020 document/query 或 023 逻辑调用、释放结果前，通过所属权威重新核验本轮资格、版本、配置与精确 payload 许可。外发只供本轮明确准许的非个人受控样本，许可覆盖适配器同内容及有限期限重试。要求单次物理发送／逐发送复核但端口无法执行时，BLOCKED 且发送为零。保持逻辑次数与物理尝试分账。漂移后无本轮新逻辑调用或结果释放，也无跨请求重放、fallback、自定义 retry 或软化上游边界。数据库事务不跨外部 await，最终释放前核验权威快照、词典与配置没有实质漂移。
- Evidence：独立 Oracle 用授权样本、精确 chunk 及落库 float 表示机制复算两支窗口、技术分数、RRF 和最终截取，核验真实 023 归一化 ID/名次/分数与精确提交集合。不比较或重现供应商的内部打分。独立记录离线、实库、020 document/query、023 与集成结果及原因。正向 Stage A 需要同一可追溯 subject 与一次连贯尝试中实际完成全部步骤。资质、批准、密钥或真正环境不可得则如实 BLOCKED 或 NOT_VERIFIED。正式评测、运营或生产数据处理状态单独留待其 owner。

## Project Structure

基线 tree 及规划工作树均尚无下表文件。下表仅登记本计划的新增机制候选。远端规划 PR 相对 main 只新增四件制品，即字节原样的冻结 Spec 与三份规划文件。后续在本次 Plan 通过独立 Audit 1、规划准入和适用归属批准之前无实现写入。下一步先取得 Developer 授权和规约指明的精确路径准入：

| 拟准入路径 | 独立责任 |
|---|---|
| apps/server/api/src/ai/lexical-hybrid-retrieval/rrf.ts | T2502 独立纯函数。新生产路径，需独立 EXACT ownership。 |
| tests/ai/lexical-hybrid-rrf.test.ts | T2502 纯离线验证。现有生产归属不包含此测试路径。 |
| apps/server/api/src/ai/lexical-hybrid-retrieval/lexical-rank.ts | T2503 仅受限 PG 词法排名。新生产路径，需独立 EXACT ownership。 |
| tests/db/lexical-hybrid-lexical-rank.test.ts | T2503 隔离库安排、验证证据和关停。复用 022 文件只读。 |
| .specify/change-bindings/025-lexical-hybrid-retrieval-foundation.json | 同一 025 实现 PR 的 schemaVersion 2 FEATURE_IMPLEMENTATION 绑定。机制阶段只列当时的实际实现路径。集成准入后随真实 diff 增补，始终只保留这一份最终绑定。 |

当前 registry 的路径为 020、023 各自 adapter prefix，024 dense prefix/schema/042，017 现有消费及极窄共同归属。不存在 025 条目。归属 PR 与实现 PR 分开，unknown path fail-closed。实现绑定只匹配实际 diff（含删除/重命名端点），不声明广义 ai 前缀。测试目录排除于 validate-change-governance.mjs 的生产所有权分类，仍受 Plan 允许路径与变更证据约束。隔离机制路径与 024/017、共享 schema/barrel、迁移、CI、现有 tests inventory 无写交集。代码验证对照 scripts/guard-static.mjs Rule 17 行 875–973、Rule 19 行 998–1114，020/023 architecture 守卫分别涵盖私有导入、禁止广义根与无新 egress、无 app wiring。维持保护，验证不得靠改 guard。若共享路径或监管目录确有需要，按 T2504 另审。集成没有继承此表的授权。仅保留以下可识别的验证锚点，写入在 T2504 后执行或证据归档时按实际准入：tests/integration/lexical-hybrid-retrieval.test.ts、tests/evidence/lexical-hybrid-integration-admission.json、tests/evidence/lexical-hybrid-stage-a.json。三者当前均不存在。实际测试构造、待测调用路径和 Stage A 执行入口在 T2504 后定向规划。

## Verification Plan

| ID / Spec references | 验证与命令 / 环境 | 可观察结果 |
|---|---|---|
| V01 · FR-001、FR-002 · AS-01 · SC-001 | T2503 PG18 isolated + T2505 同一真实 024 兼容快照。runtime 角色权限和独立 SQL oracle | 全集先准入，错 Case／Scene／阶段／年龄／版本／权限不进入拟排名数据。合法 lexical-only 可处于 dense 窗外。 |
| V02 · FR-002、FR-006 · AS-01、AS-03、AS-06 | T2503 默认运行轻量测试并明确真实用例 skip，另按 Design 1 执行 S25_LEXICAL_PG_VERIFY=1 唯一 opt-in 命令，并审阅实际运行及清理 | 两个 extension/版本和字典的同库证据、SQL ranking/窗口、空与缺字典区别、最小 vector probe、已加载字典差异、runtime 不能 DDL、清理。数组机制证据不覆盖业务表 FORCE RLS。 |
| V03 · FR-003、FR-004 · AS-02、AS-03、AS-04 · SC-001、SC-002 | T2502 `bunx vitest run tests/ai/lexical-hybrid-rrf.test.ts`。T2505 同轮 oracle/端口 contract | 手算分数、精确 ties、重复/缺名次拒绝。融合后一次逻辑 023、有界唯一集和结果一一匹配。 |
| V04 · FR-001、FR-005、FR-007 · AS-01、AS-05 | T2504 current main/Frozen artifacts、actual ownership、024 exact-head Audit/merge/contract evidence 和重定稿 | 同一已审兼容快照及合法调用边界，集成 Plan/Checklist/Tasks 重冻前禁止集成。 |
| V05 · FR-004、FR-005 · AS-03、AS-04、AS-05 · SC-002 | T2505 Vitest + 真实 PG18。等到 V04 锁定实际测试入口 | 已证空集、词法零命中、失败、未知、模型/密集缺覆盖、权威冲突与重放逐项区别。RLS、高匹配未准入、名单异常和漂移无失效释放。 |
| V06 · FR-005 · AS-05 · SC-002 | T2505 测试获准 payload、受限内部同内容重试、一次物理/逐次复核不满足、外部 await 前后漂移 | 对 document/query/rerank 分别检查准许的逻辑及物理数量。受阻发送为零。漂移后本轮无新逻辑调用，无过期释放。 |
| V07 · FR-006、FR-007 · AS-02、AS-06 · SC-003 | T2506 Stage A isolated PG18 + 实际 020 两种 role + 实际 023，由 V04 冻结入口，端口启用前另核实际授权 | 新鲜 exact-head、同库同轮、确切 corpus/配置/扩展与字典、规范化实测回包、独立复算及成本报告。逐项记录成功、失败、阻断或未验证及其原因。 |
| V08 · FR-001–FR-007 · AS-01–06 · SC-001–003 | T2501/T2507 Spec + Change Governance 与 self-test、`bun run guard:static`、守卫 Vitest、canonical CI 六项及现有 CI 的 `node scripts/verify-all.mjs` 和真实上传归档 | scope-negative、路径回读、无受保护历史修改，独立审核约束与精确验证产物追溯。机制可以先单独实现和审阅。完整实现及正式关闭使用同一实现 PR，托管归档按既有工作流生成。 |

## Task evidence and closeout

1. 本规划准入 PR 相对 main 增加冻结 spec.md、plan.md、checklist.md、tasks.md。它应作为最终 PLANNING source。先独立审核规划，再在单独的实现归属 PR 登记两条机制 EXACT 路径。随后可在一个 025 实现分支／草稿 PR 写测、落地、验证两机制，所有任务保持未勾选。该实现 PR 可以积累已独立验证机制和后续集成，只有计划内完整证据具备且全部适用门槛通过，才由 Owner 作为一份 IMPLEMENTATION PR 合入。
2. T2504 获得证据后另开定向规划 PR，保持原始 PLANNING 源的 [REQ] 和 [VERIFY] 逐字一致。实际集成生产路径若需新增 grant，以独立实施归属 PR 预先登记，保留之前两机制归属。执行者更新实现分支至这些实际合入物，使用同一精确 feature binding，并把变化限制为准入路径。最终 GOVERNANCE source 是实际引入最后所需 025 权限的一份合入 PR，其 ownership diff 本身必须建立 025 归属且按其 head 的完整 registry 解析时覆盖最终绑定所有生产路径。无额外路径时可用最初机制归属 PR。只引用实际合入、同仓库、目标 main 的三份不同 PR 与其 exact head / merge SHA，避免用仅改 Plan/Tasks 的补订 PR 充作 PLANNING source。
3. 随真实实现 PR 提交实际执行的两项机制测试、T2505 Vitest 测试和首次产生的 025 证据文件。T2504 的 admission JSON 来自实际只读核对和复审，记录真的上游 PR/head/merge、Audit、受审契约与路径及权限判定。该证据在允许的实现阶段归档，不把只读闸门本身变成写步骤。T2506 的 Stage A JSON 仅在真实运行后提交脱敏原始核验信息和终态。Positive evidence 若需要后附提交，绑定被验证的实现 subject 和实际输入 blobs，并对最终候选证明除真实证据外字节一致；运行最终外部 CI 并保存实际结果。禁止以通用 CI PASS、预期值、空记录或手工伪造 025 测试证明真实运行。
4. 实现 PR 合入后，由独立治理 PR 在 .specify/task-provenance-registry.json 的 postMergeCloseouts 增添一条有限 025 权限并先合入。授权真实 T2501–T2507 及其实际有证据的精确路径。映射两项现有校验脚本使用 TREE 身份，锁定实际 source head 和 blob SHA。实测新增的 tests 或 evidence 使用 IMPLEMENTATION DELTA，必须确实存在于实现 PR 的变更清单。受审 PLANNING 的 spec.md 与 tasks.md、GOVERNANCE 的实际登记与 IMPLEMENTATION 的 .specify/change-bindings/025-lexical-hybrid-retrieval-foundation.json 也以实际 DELTA 核验。各有 verification 的 source 至少关联一个实有的成功 pull_request workflow，核验精确 source head 和 Actions 信息。机制 opt-in、集成及 Stage A 的专用证据另行检验，不能只凭默认 CI。
5. 最后另开证据关闭 PR，只在已批准的 trusted-base registry 后勾选有证据的任务及提交 .specify/task-evidence/025-lexical-hybrid-retrieval-foundation.json。采用 schemaVersion 4、provenanceKind POST_MERGE_CLOSEOUT、准确 closeoutBindingId，按本合同提供 taskIds、精确 reqContract/verifyContract、其 verificationPaths 和实际 ciRuns。消费者不得自行添加 sources/files、扩大 taskIds 或改写历史字节。核对本地 validate-change-governance 与托管 validate-task-evidence-remote 都 PASS 才可关闭。阶段机制能先交付证据并供审阅，任务完成权限等待这个独立关闭流程。

| Task | 固定机器证据与职责 |
|---|---|
| T2501 | GOVERNANCE TREE .specify/scripts/validate-change-governance.mjs。执行并检查实际基线、预先登记与精确绑定，通过对应 scope 验证。事后从实施记录和远端审计复核实际门槛。 |
| T2502 | IMPLEMENTATION DELTA tests/ai/lexical-hybrid-rrf.test.ts。运行并复核机械 oracle 与负例。 |
| T2503 | IMPLEMENTATION DELTA tests/db/lexical-hybrid-lexical-rank.test.ts。包含默认无网络测试和独立真库 opt-in，核验阳性执行输出。 |
| T2504 | IMPLEMENTATION DELTA tests/evidence/lexical-hybrid-integration-admission.json。载明准确上游实现、审计、契约和授权等实际证据并供独立核对。 |
| T2505 | IMPLEMENTATION DELTA tests/integration/lexical-hybrid-retrieval.test.ts。真实演示组合、前过滤与并发失效场景，独立审查实际运行结果。 |
| T2506 | IMPLEMENTATION DELTA tests/evidence/lexical-hybrid-stage-a.json。关联已执行正向 PG18 和真实提供者尝试、同轮身份以及复算材料。 |
| T2507 | IMPLEMENTATION TREE scripts/verify-all.mjs 与 scripts/guard-static.mjs。以现行托管 CI 执行，使用工作流上传产物与手工实测记录核验完整回归。 |

## Cross-artifact Analysis

执行矩阵见 checklist 末节。复核 7 FR、6 AS、3 SC 均可追到任务和精确证据条目。独立机制可在其可证范围内闭环。V04/V05–V07 的接口、写入路径和集成命令因当前上游缺失处于阻断，已有明确关闭条件。当前无须引入新的产品决定或改写冻结规格。若实物只能支持 C 的最终结果或需要新的共用职责，触发冻结 Spec 的停止规则。Audit 1 对本候选只可判定所观察的范围与阶段门，集成须另行复审。

## Rollback / Recovery

机制没有 schema 变更或部署开关。测试按本轮资源分配记录精确清理。将来 025 启动前若词典、provider 或权限前置失效，停止该轮和后续新操作并保留脱敏终态。已发送请求不作可取消承诺。回滚以待审实现 PR 的独立边界处理，不移除 024 或 022。

## Complexity Exceptions

无。
