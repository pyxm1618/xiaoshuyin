# Implementation Plan: Slice 25 — Candidate B 词法混合检索基础

**Feature**: [025 冻结规格](spec.md)
**Date**: 2026-11-29
**V1 Phase**: Phase 3 — 专业知识与 AI
**状态**: T2504 定向规划草案。待 Main 正式验证及独立 Audit 1
**规划基线**: Main a9ea436d756568c0bfa526a8b1629e0a30d3b3e9。首次规划基线 e6c24f6776b41f201a83e03c047bf88e8c5da8c5。冻结规格提交 2290c537de4f03c9d70543e54d77967b993660d2，blob 4f8c8d3631403f4138d5d5e62e5b1e5fd24cac35。

## Upstream Traceability

| 合同 | 冻结规格 / 本计划 |
|---|---|
| 总产品需求 §25、总体技术架构 §11.1/§11.4–11.5/§19A.2、V1-X01/C34/C37 | 专业来源、发布及排除规则由现有 owner 保留。FR-001、FR-007，V01/V05/V08。 |
| V1-C20–C22/C25/C39/C41，V1 技术设计 §9/§9.1/§13.4/§32.13 | 同轮同准入全集、RLS 和端口调用前门禁。FR-001、FR-004、FR-005，V01/V04/V05/V06。 |
| V1-C03/C24/C27/C28/X11/X14，V1 技术设计 §4.2/§13/§20/§32/§38 Phase 3/§40 | 受限技术排名、真实证据、失败及未知保持，正式 Gold 与生产不在本切片。FR-002–007，V02–V08。 |

## Summary

在现有模块化 API 服务内实现两个可独立复用的机制。一个函数将两支已验证的名次合并，另一个通过现有 PG 客户端仅排序已经准入的 chunk 全集。分别用纯函数和真实 PostgreSQL 测试证明机制。各自通过前置准入后可先行，两个任务无共享可写路径。完整 Candidate B 以 024 已审计合入的同轮资格、确切版本/chunk 和重排前 dense 排名接缝为上游。本次仅根据已合入的 T2410 实物定向冻结调用、路径和验证入口，独立审阅与实现准入仍须分别完成。

## Technical Baseline

**Runtime / Language**: Node.js 26.13.0、ESM、TypeScript、现有 Fastify 5 模块化服务。
**Dependencies**: 现有 node-postgres，020/023 已公开端口和现有 PostgreSQL FTS。不增加依赖、环境变量要求、服务或 API。
**Storage / Migration**: PG18，pgvector。PG18 隔离数据库使用已验证的 pg_jieba 测试环境、授权字典与配置。无新增业务表、索引、迁移或 schema 导出。仅消费 024 维护的派生数据。
**Testing / Eval**: Vitest 确定性、真库与安全边界验证。正式 Promptfoo / Gold 与候选质量比较由批准路径处理。
**Deployment target**: 仅受控 Stage A 技术证据。目标运行阶段的兼容性与切换由其 release gate 确认。独立 PG Vitest 命令拥有并清理本轮 Docker 资源，不使用开发共享数据库或添加正式环境变量。

### 首次规划时的远端核对（历史）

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

025 私有词法模块只对已完整准入的稳定 ID/原始 chunk 文本绑定列表及同一 Query 排名。调用参数按已有 node-postgres 客户端，运行在调用方已验证并持有的事务内。机制入口为 rankLexical(client, query, admittedChunks, expectedDictionary)，client 仅需现有 PoolClient 的 query 能力，admittedChunks 为只读 {chunkId, text} 列表，expectedDictionary 是环境已核验的非空实际字典设置，从受控配置取得。模块不创建连接、不解析身份或接收 public 请求。T2505 仅按下文 Design 3 收窄 query 参数类型，原实现行为保持。只有受审集成调用者可从实际 024 同轮绑定构造列表。上游无法在受控事务/同轮规则下提供原文、全集或绑定时停止。输入保留完整身份，排序结果只返回原 ID、有限技术分数及连续名次。同支重复、空白文本/ID、畸形或越界返回视为无效。数据库/配置失败直接交由集成结果分类。

采用现有参数绑定 SQL 和物化 admitted relation。仅将本轮受控、已验证完整的 ID 与正文平行数组绑定为行，检查身份与文本到行的一一对应后才评分。使用同一确认有效的 public.jiebacfg 对 chunk 运行 to_tsvector，对原 Query 运行 plainto_tsquery，以 @@ 确定匹配。对匹配用 ts_rank_cd(..., 0) 降序，平局用 PostgreSQL COLLATE "C" 按原稳定 ID UTF-8 字节升序。固定词法窗口 20，连续名次从 1 起。拒绝空白 Query。非空 Query 产生空 tsquery 或无匹配时，保留真实执行及其零结果状态。空全集由集成权威先独立验证，字典缺失或读库异常不生成空成功。仅使用同轮已核验的 pg_jieba extension、配置、活跃字典和版本。独立夹具快照记录镜像 digest、扩展/配置、已加载字典名与实际字节摘要以及差异词探针。配置/字典由有权的隔离环境准备者验证，应用角色无 DDL 或提升权限。开始词法查询前在同事务检查 pg_jieba 已注册、public.jiebacfg 存在、current_setting('pg_jieba.user_dict', true) 与绑定的字典设置一致。设置名一致只证明配置绑定，实际文件字节和差异词仍须实证。实际运行时可重新检查的配置及部署绑定须由集成计划对照实物选定。词法不先用 dense Top K 限定输入。

独立 PG 测试使用 022 Dockerfile 构建上下文，沿用批准的 vector bootstrap。只允许隔离库 setup 管理角色安装 pg_jieba 与准备词典/夹具。应用角色用现有 xiaoshuyin_app，记录与 setup/migrator 角色分离，以及 NOSUPERUSER、NOBYPASSRLS、非受保护 schema owner 和无 schema CREATE。通过实际权限事实及无破坏性负例证明该角色不能在受保护 schema 创建对象。该机制对传入数组执行查询，能证明未列入输入的行不参与排行及角色无生产 DDL 权限。受保护业务表上的真实 FORCE RLS、错误 actor 隔离和权威准入由 T2505 在上游实物上证明。

确认正向运行的同一个隔离数据库中 pg_extension 实际注册 pgvector（扩展名 vector）和 pg_jieba，并以 runtime 角色执行真实 vector distance 与词法排名。比较批准定稿中的差异词在原始字典和加载自定义字典时的实际 token/tsvector（沿用 022 指明的“手机使用合约”及 D02 作为固定探针），记录测试字典标识、字节 SHA-256 和从分词到查询可见的正向差异。用独立 SQL oracle 逐文档计算匹配与原始分数，在测试代码独立排序截断，预先声明至少一个非平局、一组平局、窗口外候选、高匹配但未准入的候选、合法零命中、错误字典绑定、数据库报错与无效输入。新增排名语料仅使用明确获准的非个人文本并记录 hash、来源、权限和预期。022 fixture 的本地技术用途不包含外发许可。

默认 `bunx vitest run tests/db/lexical-hybrid-lexical-rank.test.ts` 只运行无 Docker/网络副作用的输入、结果和配置防护测试。真实测试通过测试文件内的 `S25_LEXICAL_PG_VERIFY=1` 显式 opt-in；无 opt-in 时 Vitest 明示实际跳过，证据为 NOT_EVALUATED，仓库默认 G1 可正常跑全量且不增加 Docker 工作或改 600 秒限制。正向运行命令为 `S25_LEXICAL_PG_VERIFY=1 bunx vitest run tests/db/lexical-hybrid-lexical-rank.test.ts --pool=forks --minWorkers=1 --maxWorkers=1 --testTimeout=570000`。只启动测试专用、回环随机端口、唯一标识的资源。镜像构建最多 300 秒，启动合计最多 90 秒，SQL/探针合计最多 90 秒，清理保留 60 秒。对子进程和 DB 请求设置有限时限，启动成功即记录本轮精确资源 ID，finally 清理并核实；最多涉及一套正向实例与一套必要字典对照实例。已显式启用而缺 Docker／环境／权限时输出真实 BLOCKED 或 NOT_VERIFIED 并使正向验证命令非零，实测失败或清理失败则 FAIL。成功要求真实套件实际执行无跳过。测试每个执行阶段无模型、无共享 CI/compose、迁移、022 文件变更。

### 2. 可独立验证的 RRF

025 私有入口 fuseRankings(dense, lexical) 接收两份有界有序记录。每份含同一不透明的尝试绑定标识及只读 {chunkId, identityDigest, rank} 列表，每条均来自已验证的边界。输出保留 chunkId、identityDigest、两支可空名次及可复算的 RRF 分数，按融合顺序排列。拒绝两支空白或不匹配的尝试标识。每支必须从名次 1 开始，列表位置与名次一一对应，拒绝同支重复 ID、名次间隙、颠倒或超窗。跨支同 ID 且身份摘要完全一致是合法重叠，只保留一项和两支贡献。同 ID 身份、来源、版本证据不一致拒绝整轮。独立函数可以发现列表内间隙，没有权威全集证据时无法证明缺少尾部候选。T2505 使用真实 024 覆盖和两支独立执行证据验证尾部完整性。无全库访问、资格评估、数据库、供应商或 retry。等权 RRF 常数 60，贡献为 1/(60 + 一基名次)，缺席贡献为零。两支每支上限 20，融合提交上限 20，最终重排取至多 5。均为 B 的技术试验上限，须在 024 接口出现时确认能绑定可比较的真实 dense 窗口。比较有理数用小整数分子分母交叉相乘避免浮点伪平局，外显分数用于核验，精确平局按原 ID UTF-8 字节升序。先合一，再截取。AS-03 中已核验词法执行且零命中时，只使用真实 dense 贡献。上游状态由集成调用者正向校验，函数没有把失败转作空列表的 API。纯函数测试重叠／单支项、截断、同 ID 内容冲突、一基与缺项、完全平局、输入不被改写和手算 oracle。

### 3. 024 同轮接缝与最小集成门

#274 提供 024 资格、投影和 dense 路径，#275 冻结 T2410，#287 实装。#287 exact head `fb6b3b06b3553bf37b6d0afdd0d46723340ff5ff` 完成独立 Audit 2 及六项检查。合入 Main `a9ea436d756568c0bfa526a8b1629e0a30d3b3e9` 的父提交是原 Main `99f9a508c16a26300f711a1a0c5109697a39ecf4` 与该 head，tree `a385aa22635574462b6f0ba74c6259b53109240f` 与该 head 相同。候选 canonical 产物 15479470931 记录 3815 通过、0 失败、20 跳过。本地 stock 16/16、严格 PG18 4/4，含普通角色、真实扩展、词典和 D02。正式准入时重查合入 Main CI 46629258754、治理 46629258997、独立审计原始记录及准确上传产物。发生 Main 漂移则复核差异与新检查。 [#287](https://github.com/pyxm1618/xiaoshuyin/pull/287) · [候选归档](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46627007478/artifacts/15479470931)

- 当前 017 消费 owner（实际 blob `b019d9459187e566be0de21be9c829957f17df09`）由 024 委托核查已验证 actor、Family、Case 与目标绑定、Scene/Intervention、资格、Consent、Compliance、Safety、版本、来源及消费 RLS。#58、#274、020 公开端口 #153/#175 和 023 端口 #172 均已合入，020/023 只经公开 `index.ts` 使用。025 不提供资格、权威事实或 caller supplied 候选 ID。
- 唯一新增生产落点 `apps/server/api/src/ai/lexical-hybrid-retrieval/index.ts` 固定组装 024 服务内部 `retrieveCandidateBContext`（blob `aae4dac4ae09404a34a56b8a572fbe048467c607`）。输入沿用已认证的 pool/actor/familyId/caseId/targetPersonId/query，以及受信任 owner、020/023 与两个精确许可读取依赖。内部入口类型由 `Parameters<typeof retrieveCandidateBContext>[0]` 排除 `candidateB` 得出，固定操作在模块中组装。请求、调用者和通用配置均不得传回调。无新增生产布线。
- `readLexicalBinding(db)` 只收到 `CandidateBDatabase`，用固定只读 catalog/settings SQL 返回实际 pg_jieba、版号、`public.jiebacfg` 与活动词典，缺项返回 null。预期配置的字典 SHA-256 来自独立核验的部署字节，由受信任服务设置固定；与请求隔离。缺部署绑定则阻断，不把 022 测试字典设为生产默认。024 将 SHA 和实测回执绑定到 B attempt，后续在 owner 决策中重读。两操作只获限于当前事务与操作期限的 `query(sql, values)`，必须等待固定参数化 SQL，禁写入、角色/事务控制及缓存、记录、外发原文。未执行、失败或悬挂查询阻断决定。
- `select(db, {attemptId,query,corpus,denseRanking})` 获冻结的同轮原文全集和 dense `{id,distance}` 窗口。024 验证全集兼容投影，并逐项重建文本。以权威行的 exact version ID/revision/semver、content/source-set/pointer/chunk hashes 和来源 ref/version/hash/locator 绑定两支身份。025 对全集调用 rankLexical，检查两支覆盖和顺序、调用原 fuseRankings，再只返回 `{attemptId, ids}`。024 核验本轮 1–20 个唯一准入 ID 并组装精确 023 payload。释放为已证 EMPTY 或至多五条许可引用和技术 provenance，dense 窗外项距离为 null，不释放原文或原始权威对象。
- `lexical-rank.ts` 仅将参数缩窄成 `query<Row extends QueryResultRow>(sql: string, values?: unknown[]): Promise<QueryResult<Row>>`，兼容 024 facade 和既有 pg Client/PoolClient 测试。SQL、行为、原测试及 rrf.ts 保持。无强转至 raw PoolClient 或引入 024 私有文件。
- #187 仍为原 PLANNING。#188 已登记两机制 EXACT 路径。#213（远端 `6679383e7360cf5aa30f862d70c5509c6713bc40`）为唯一未合入的实现草稿。定向规划只改 plan/tasks/checklist；保留冻结 Spec 和历史任务 [REQ]/[VERIFY]。等 Main 证据、独立 Audit 1 与 Owner 合入规划，再另行登记唯一 EXACT index.ts。确认 Developer 授权后同步 #213 到实际 Main、核对竞争路径、原机制差异及权限，再开始 RED。任何接缝、权威或路径冲突都停止相关项。

### 4. 集成不变量和证据

- 权限边界：两支绑定同一 verified corpus、精确文本、Query/config 和尝试，所有资格在词法和 dense 各自打分前限定。不得用 caller IDs 授权。任何必须门禁未知、缺兼容向量、非空 dense 意外为空、ID/来源冲突或跨轮重放均失败关闭。明确授权范围和完整性均得到正证的空全集返回空。两支零结果、无重排，以计数证明。非空全集下允许真实词法零命中并输出正常 dense RRF，前提为本轮词法已实跑、参数和完整 dense 都证明。
- API / 合同：消费 020 与 023 的 index.ts，不导入 adapter 私有模块，不改 route/app/OpenAPI/FE。将唯一、有限且有效的融合结果按确定顺序提交恰好一次 023 逻辑操作。同 request 当轮对比精确 ID set、无重复、有效有限分数、连续名次、归一化降序和同分输入顺序，按名次截至 5。每项保留最小可授权来源/版本和分数信息。不得把 023 技术排名、未钉住的 provider revision 或未知成本呈现为生产结果。
- 外发与并发：在读排名、发起每次新的 020 document/query 或 023 逻辑调用、释放结果前，通过所属权威重新核验本轮资格、版本、配置与精确 payload 许可。外发只供本轮明确准许的非个人受控样本，许可覆盖适配器同内容及有限期限重试。要求单次物理发送／逐发送复核但端口无法执行时，BLOCKED 且发送为零。保持逻辑次数与物理尝试分账。漂移后无本轮新逻辑调用或结果释放，也无跨请求重放、fallback、自定义 retry 或软化上游边界。数据库事务不跨外部 await，最终释放前核验权威快照、词典与配置没有实质漂移。
- 许可与时钟：词典实测回执在初次 020 query 许可前；许可绑定 B route/attempt/词典 fingerprint、query SHA、完整 cohort、020 配置和精确重试参数。023 许可另绑定准确有序 chunk 及来源身份、配置、source rights、permission ref 和 21 秒预算。024 在外部 await 前的 post-COMMIT 边界以推进的数据库时钟校验当前配置及到期点，020 后和 023 后分别重新准入与重查权限/完整语料/实际词典。原 024 admin 文档入口保留，由另核准的 B 文档许可授权。要求逐物理重审或限制仅一物理发送而适配器无法实现时，在发起逻辑调用前 fail closed。
- Evidence：独立 Oracle 用授权样本、精确 chunk 及落库 float 表示机制复算两支窗口、技术分数、RRF 和最终截取，核验真实 023 归一化 ID/名次/分数与精确提交集合。不比较或重现供应商的内部打分。独立记录离线、实库、020 document/query、023 与集成结果及原因。正向 Stage A 需要同一可追溯 subject 与一次连贯尝试中实际完成全部步骤。资质、批准、密钥或真正环境不可得则如实 BLOCKED 或 NOT_VERIFIED。正式评测、运营或生产数据处理状态单独留待其 owner。

## Project Structure

本次定向相对合入 Main 只修改 plan.md、tasks.md、checklist.md 三文件，冻结 Spec 未变。下表列唯一 #213 实现 PR 的精确范围。#188 的两条机制 EXACT 已生效，新 index.ts 待独立登记。独立 Audit 1、Owner 合入、正式 Main 检查和 Developer 授权齐备后才可开始对应实现。

| 拟准入路径 | 独立责任 |
|---|---|
| apps/server/api/src/ai/lexical-hybrid-retrieval/rrf.ts | T2502 独立纯函数。新生产路径，需独立 EXACT ownership。 |
| tests/ai/lexical-hybrid-rrf.test.ts | T2502 纯离线验证。现有生产归属不包含此测试路径。 |
| apps/server/api/src/ai/lexical-hybrid-retrieval/lexical-rank.ts | T2503 仅受限 PG 词法排名。新生产路径，需独立 EXACT ownership。 |
| tests/db/lexical-hybrid-lexical-rank.test.ts | T2503 隔离库安排、验证证据和关停。复用 022 文件只读。 |
| apps/server/api/src/ai/lexical-hybrid-retrieval/index.ts | T2505 固定 025 服务调用、真实词典回执和同轮两支融合；独立 EXACT 登记后才可写。 |
| .specify/change-bindings/025-lexical-hybrid-retrieval-foundation.json | 同一 025 实现 PR 的 schemaVersion 2 FEATURE_IMPLEMENTATION 绑定。机制阶段只列当时的实际实现路径。集成准入后随真实 diff 增补，始终只保留这一份最终绑定。 |

#188 的两条机制 EXACT 路径保留。先行独立归属 PR 只新增 `apps/server/api/src/ai/lexical-hybrid-retrieval/index.ts`。现有 025 binding 声明最终实际 diff 中三条生产路径。唯一新增测试 `tests/integration/lexical-hybrid-retrieval.test.ts` 内含本地真库和受控 Stage A 入口；既有两机制测试保留。仅获准实现后归档 `tests/evidence/lexical-hybrid-integration-admission.json`，实际 T2506 达成后归档 `tests/evidence/lexical-hybrid-stage-a.json`。无新增 repo 夹具或共享 024/017/020/023、022、schema、迁移、CI、守卫、registry、Authority 改动。

## Verification Plan

| ID / Spec references | 验证与命令 / 环境 | 可观察结果 |
|---|---|---|
| V01 · FR-001、FR-002 · AS-01 · SC-001 | T2503 PG18 isolated + T2505 同一真实 024 兼容快照。runtime 角色权限和独立 SQL oracle | 全集先准入，错 Case／Scene／阶段／年龄／版本／权限不进入拟排名数据。合法 lexical-only 可处于 dense 窗外。 |
| V02 · FR-002、FR-006 · AS-01、AS-03、AS-06 | T2503 默认运行轻量测试并明确真实用例 skip，另按 Design 1 执行 S25_LEXICAL_PG_VERIFY=1 唯一 opt-in 命令，并审阅实际运行及清理 | 两个 extension/版本和字典的同库证据、SQL ranking/窗口、空与缺字典区别、最小 vector probe、已加载字典差异、runtime 不能 DDL、清理。数组机制证据不覆盖业务表 FORCE RLS。 |
| V03 · FR-003、FR-004 · AS-02、AS-03、AS-04 · SC-001、SC-002 | T2502 `bunx vitest run tests/ai/lexical-hybrid-rrf.test.ts`。T2505 同轮 oracle/端口 contract | 手算分数、精确 ties、重复/缺名次拒绝。融合后一次逻辑 023、有界唯一集和结果一一匹配。 |
| V04 · FR-001、FR-005、FR-007 · AS-01、AS-05 | T2504 current main/Frozen artifacts、actual ownership、024 exact-head Audit/merge/contract evidence 和重定稿 | 同一已审兼容快照及合法调用边界，集成 Plan/Checklist/Tasks 重冻前禁止集成。 |
| V05 · FR-004、FR-005 · AS-03、AS-04、AS-05 · SC-002 | T2505 Vitest + 真实 PG18。使用以下默认与严格命令 | 已证空集、词法零命中、失败、未知、模型/密集缺覆盖、权威冲突与重放逐项区别。RLS、高匹配未准入、名单异常和漂移无失效释放。 |
| V06 · FR-005 · AS-05 · SC-002 | T2505 测试获准 payload、受限内部同内容重试、一次物理/逐次复核不满足、外部 await 前后漂移 | 对 document/query/rerank 分别检查准许的逻辑及物理数量。受阻发送为零。漂移后本轮无新逻辑调用，无过期释放。 |
| V07 · FR-006、FR-007 · AS-02、AS-06 · SC-003 | T2506 Stage A isolated PG18 + 实际 020 两种 role + 实际 023，使用以下受控 Stage A 入口，端口启用前另核实际授权 | 新鲜 exact-head、同库同轮、确切 corpus/配置/扩展与字典、规范化实测回包、独立复算及成本报告。逐项记录成功、失败、阻断或未验证及其原因。 |
| V08 · FR-001–FR-007 · AS-01–06 · SC-001–003 | T2501/T2507 Spec + Change Governance 与 self-test、`bun run guard:static`、守卫 Vitest、canonical CI 六项及现有 CI 的 `node scripts/verify-all.mjs` 和真实上传归档 | scope-negative、路径回读、无受保护历史修改，独立审核约束与精确验证产物追溯。机制可以先单独实现和审阅。完整实现及正式关闭使用同一实现 PR，托管归档按既有工作流生成。 |

### T2505 默认与严格入口

默认在现有 stock PG18/pgvector 隔离测试数据库执行，缺 pg_jieba 与 public.jiebacfg 时校验实际 025 消费者在查询许可前 BLOCKED，020/023 发送与释放为零。真实词法正向记录 NOT_EVALUATED。RED 先观察针对待实现行为的预计失败。

```bash
bunx vitest run tests/integration/lexical-hybrid-retrieval.test.ts --maxWorkers=1 --testTimeout=120000
```

严格模式沿用已合入 [024 T2410/C17 Bash 设置](../024-dense-only-retrieval-foundation/plan.md#executable-verification-lanes-for-t2410--c17) 到最后 Vitest 命令前，随机 `run_id` 换为 `xsy-s25-jieba-` 前缀。保留 022 固定镜像、两扩展在目标库和 template1 的设置、当前 canonical 迁移、仅本轮角色/commit key、镜像内 SHA 核对和退出清理。在同一 shell 替换末条命令：

```bash
S25_CANDIDATE_B_JIEBA_VERIFY=1 S25_CANDIDATE_B_JIEBA_DICTIONARY_SHA256="$expected" \
  bunx vitest run tests/integration/lexical-hybrid-retrieval.test.ts --maxWorkers=1 --testTimeout=120000
```

严格模式缺事实非零，正向必须实跑。核对 022 D02、实际配置与词典及 `xiaoshuyin_app` 无超级用户、BYPASSRLS、DDL。新测试内用现有 setup helpers 创建独立 Case，验证 017/024 FORCE RLS、错误 actor/Case 与错误 Scene、阶段、年龄、权限、来源及版本拒绝。预声明至少 21 个准入项、能进入融合窗的真实 lexical-only dense 窗外项及高匹配却被拒绝的项。用同库 backend PID/xact、实际原文 UTF-8/空白和 SHA 验同轮，并独立复算全量落库 float32 L2、逐文档 `ts_rank_cd`、RRF 与排名限额；检查唯一精确 023 逻辑调用和最多五条释放。分别覆盖已证空集、真实词法零命中、未执行/错误 SQL、缺尾或不兼容投影、错误词典/配置、伪造/冲突/重放、外部等待前后漂移和 023 回包缺项/多项。测试 authority/端口仅作确定性本地响应，独立统计每阶段逻辑/模拟物理次数。保留 commit/tree、镜像、022 blobs、实际迁移与角色、词典和清理记录。

### T2506 单次受控真实 Stage A

使用同一严格隔离设置。T2505 后先验证 Owner 对本轮 B 的单独授权及准确的本地 manifest SHA。Manifest 限定一次尝试、B 用途、查询/文档字节和 hash、权限与版本来源、端点与模型配置、明确到期和预算、端口同内容有限重试、允许留存的脱敏证据。#274 的 22 段原创新编合成文本可作为基础，冻结本轮 B 的 query 与最少必要合成补充，预声明有效词法、尾部和强匹配排除项。先批准并在本地严库确认词法条件。#274 的 C 许可不转移，022 D02 留在本地。真实模型可能改变 dense 尾部，按预先登记的 oracle 检查，未满足条件如实报告，禁止自动追加尝试。

```bash
: "${S25_CANDIDATE_B_STAGE_A_MANIFEST:?required Owner-approved local manifest}"
S25_CANDIDATE_B_JIEBA_VERIFY=1 S25_CANDIDATE_B_JIEBA_DICTIONARY_SHA256="$expected" \
S25_CANDIDATE_B_STAGE_A=1 S25_CANDIDATE_B_STAGE_A_MANIFEST="$S25_CANDIDATE_B_STAGE_A_MANIFEST" \
  bunx vitest run tests/integration/lexical-hybrid-retrieval.test.ts \
    -t 'Slice 25 Candidate B authorized Stage A' --maxWorkers=1 --testTimeout=240000
```

**实际出站与离线探针。** 在独占测试进程中，先保存真实 fetch，再于任何端口创建、测试内加载或调用前安装一个测试专用共享 `globalThis.fetch` 包装。020 默认 transport 动态读取 fetch，023 默认 transport 在构造时捕获 fetch，均使用各自的已合入公开端口和默认 HTTP 路径，不启用注入 transport/fetch。预期端点、阶段、模型、角色及请求字节由独立获准 manifest 和同轮 oracle 先生成，绝不从待发请求反向建立期望。实际请求必须是已授权 HTTPS origin、端口、精确路径、无额外搜索参数/用户信息/片段的 POST。核验确切原始 UTF-8 body SHA、模型、document/query 角色、参数、整批文本顺序、023 候选及次序。023 请求结构无 020 role 字段，以准确 023 阶段与协议核验。禁止跨阶段、额外发送、替换请求及跳转。包装每次核验实际阶段、唯一逻辑请求身份、物理序号、正常未终止的阶段、审批的同内容重试条件及推进数据库时钟，在同步预留本次发送后将原 URL/input、原 init（含原 signal）原样交给保存的 fetch。已有 signal 已取消、字节或期限不符即拒绝。只记录脱敏阶段、计数、摘要与安全错误，不记录请求/响应原文、凭证或完整 header/URL 错误。恢复 fetch 放在 finally，异常也不得留置。

020 保持 `redirect: 'error'`。该策略下 fetch rejection 无法区分被挡的 3xx 和其他网络失败，所以包装将 020 的任何 fetch rejection 或意外可见 3xx 封为本阶段终态，后续适配器尝试不得转发。023 保持 `redirect: 'manual'`，原 3xx 响应交回公开端口作 terminal/no-follow 分类，包装同时封止本阶段。对于确知非跳转、受授权且端口判为可重试的响应，仍只允许同一请求字节按授权的有限次数重试。离线 canary 通过实际两个默认端口和测试替身下游核查原 init/signal、两种实际 redirect policy 及正确预期转发；错误正文、阶段、端点、方法、redirect policy、已取消信号、未获准重试或过期均从首次拒绝起零转发。各自模拟终端跳转，证明向跳转目标零转发且终端后重试零转发。020 同时验证 redirect:error 导致的 fetch rejection 路径。默认 CI 只运行这些无网络探针和 stock 负例。

**一次性消耗与时限。** 在首次新逻辑请求（文档也包括在内）前，完成准确 subject/tree、批准 attempt ID、manifest SHA、角色、目标、当前权限、时钟与环境校验。Owner 指定唯一持久化的 repo 外受限目录，同一批准的任何运行均必须用该目录。验证权限为仅运行者（目录 0700、文件 0600）与真实非符号链接路径。以批准的 attempt ID、subject 和 manifest SHA 的确定性绑定为键，原子排他创建 claim 文件（例如 `open('wx')`），同步文件和目录落盘后才继续；该 attempt 的 ID 独立唯一并且只按批准的 subject/manifest 绑定解析。已存在、空文件、部分写入或路径/写入验证失败一律阻断。首次 claim 后即消耗批准，进程中断、部分运行、取消、清理或失败都不得删除、换目录或重开；请求已经发出时不承诺撤回。claim 不归临时数据库的清理范围。

020 document 和 query 固定 `EMBEDDING_MAX_ATTEMPTS=2`、`EMBEDDING_REQUEST_TIMEOUT_MS=10000`、`EMBEDDING_TOTAL_BUDGET_MS=21000`、`EMBEDDING_RETRY_BASE_DELAY_MS=250`，按实际已合入配置读取并比对。023 使用现有两次、每次 10 秒、最多一次 1 秒退避的 21 秒预算。该端口的预算许可不代替精确请求核验。最多四次逻辑调用共 84 秒端口预算，另计准备、权限和验证。Stage A 测试上限 240 秒，外发截止取 Owner 批准的更早期限、实际权限/准入窗口和测试起算后 210 秒的最早者；另保留至少 30 秒做核验、结束和清理，外层 setup/cleanup 自己有界且测量。以隔离 DB 的实际时钟及单调经过时间校验，串行绑定阶段。新的逻辑调用必须有完整预算，任何物理请求剩余窗口无法容纳该次超时就零转发。测试计时不是批准来源。T2505 无真实外发，沿用 C17 有界 readiness/setup 与单 worker 每测试 120 秒；本地权限/Oracle 运行超时须诊断，不无限放宽。

**B 文档和证据。** 使用 `generateDenseKnowledgeProjection` 的当前 admin account/assignment，原 024 owner 核验现行发布版本、Scene/Intervention、真实来源权利以及 reviewer/approval proof/qualification 和必要的当前复核。文档许可读取方对原 `ProcessingRequest` 中精确 purpose、versionId、contentHash、sourceSetHash、configFingerprint、完整有序 pointer/chunkHash、maxAttempts/总预算/超时/退避逐项比对，返回当前 sourceRightsRef/externalPermissionRef 和 expiresAt。外层 B manifest 另绑定批准尝试、上述同一版本/来源/精确 chunk、批次正文与顺序及每批预算；024 payload 不扩字段，也不继承 #274 许可。先两批文档并独立从已提交库读回，再按同一 025 入口执行真实 query 和至多一次重排。被拒绝同文本副本仅在隔离对抗夹具使用已获准的对应向量，不增加外发。

所有正向及失败结果先留在受限的 off-repo 目录，标为 provisional；保留同轮、各阶段逻辑/物理计数、脱敏实际结果、成本或 UNKNOWN 与 oracle。外层 shell 确认 Docker/DB、临时凭证及测试资源均已成功清理后，独立核对真实分类、输出 hash、准确干净 subject/tree、执行代码和输入 blobs、权限、回执及终态。只有同轮正向完整且核对通过才可另加 evidence-only commit 写入指定 Stage A JSON；其实现与验证输入相对已验证 subject 须字节一致。失败、终止或清理失败只保留真实 off-repo 记录，且 claim 持续有效。

## Task evidence and closeout

1. #187 相对其 base 增加冻结 spec.md、plan.md、checklist.md、tasks.md。#187 仍作为最终 PLANNING source。先独立审核规划，再在单独的实现归属 PR 登记两条机制 EXACT 路径。随后可在一个 025 实现分支／草稿 PR 写测、落地、验证两机制，所有任务保持未勾选。该实现 PR 可以积累已独立验证机制和后续集成，只有计划内完整证据具备且全部适用门槛通过，才由 Owner 作为一份 IMPLEMENTATION PR 合入。
2. 核对 T2504 实物后本次另开定向规划 PR，保持原始 PLANNING 源的 [REQ] 和 [VERIFY] 逐字一致。实际集成生产路径若需新增 grant，以独立实施归属 PR 预先登记，保留之前两机制归属。执行者更新实现分支至这些实际合入物，使用同一精确 feature binding，并把变化限制为准入路径。最终 GOVERNANCE source 是实际引入最后所需 025 权限的一份合入 PR，其 ownership diff 本身必须建立 025 归属且按其 head 的完整 registry 解析时覆盖最终绑定所有生产路径。无额外路径时可用最初机制归属 PR。只引用实际合入、同仓库、目标 main 的三份不同 PR 与其 exact head / merge SHA，避免用仅改 Plan/Tasks 的补订 PR 充作 PLANNING source。
3. 随真实实现 PR 提交实际执行的两项机制测试、T2505 Vitest 测试和首次产生的 025 证据文件。T2504 的 admission JSON 来自实际只读核对和复审，记录真的上游 PR/head/merge、Audit、受审契约与路径及权限判定。该证据在允许的实现阶段归档，不把只读闸门本身变成写步骤。T2506 的 Stage A JSON 仅在真实运行后提交脱敏原始核验信息和终态。Positive evidence 必须在外层清理及独立终态复核后通过仅增证据的提交追加，绑定被验证的实现 subject 和实际输入 blobs，并对最终候选证明除真实证据外字节一致；运行最终外部 CI 并保存实际结果。禁止以通用 CI PASS、预期值、空记录或手工伪造 025 测试证明真实运行。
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

执行矩阵见 checklist 末节。复核 7 FR、6 AS、3 SC 均可追到任务和精确证据条目。独立机制可在其可证范围内闭环。V04 绑定真实 T2410 合入与独立证据，V05–V07 分别覆盖默认负例、隔离真库及单独授权的真实外发。当前无须引入新的产品决定或改写冻结规格。若实物只能支持 C 的最终结果或需要新的共用职责，触发冻结 Spec 的停止规则。Audit 1 对本候选只可判定所观察的范围与阶段门，集成须另行复审。

## Rollback / Recovery

机制没有 schema 变更或部署开关。测试按本轮资源分配记录精确清理。将来 025 启动前若词典、provider 或权限前置失效，停止该轮和后续新操作并保留脱敏终态。已发送请求不作可取消承诺。回滚以待审实现 PR 的独立边界处理，不移除 024 或 022。

## Complexity Exceptions

无。
