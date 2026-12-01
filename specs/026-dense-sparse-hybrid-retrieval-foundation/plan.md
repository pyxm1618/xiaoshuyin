# Implementation Plan: Slice 26 — Candidate A 密集与稀疏混合检索基础

**状态**：T2604 接缝复核与集成补订。待独立 Audit 1、路径登记和相应授权。
**规格**：[Spec](./spec.md)，PR #255 最终 head `d9239c55786c3bc4201269fc64886798aba87936`，blob `5fc1579fa2ead61602ee2608e463191cb6724b94`。
**基线**： [main `3a36339d78fe4e2f829ae4c22370e5aa5a646c5b`](https://github.com/pyxm1618/xiaoshuyin/commit/3a36339d78fe4e2f829ae4c22370e5aa5a646c5b)，包括 #162 的 041 与 #168 的 021 技术实证。

## Upstream Traceability

| 权威 | 规划投影 |
|---|---|
| [总产品需求 §25](../../Docs/总产品需求.md)、[总体技术架构 §§11.1–11.5、19A.2](../../Docs/总体技术架构.md) | 保留专业来源、版本和适用性。A 使用 dense+sparse / vector+sparsevec / fusion / qwen3-rerank。正式专业标签批准与 A/B/C 同集比较属另行流程。 |
| [V1 产品需求](../../Docs/V1产品需求.md) V1-C03、C20–C22、C24/C25、C27/C28、C37、C39/C41、V1-X01/X14 | 真实用途和版本、先准入后排序、失败与未知分开、受保护数据最小化、无业务或专业权威写入。 |
| [V1 技术设计](../../Docs/V1技术设计.md) §§4.2、9/9.1、13、32.6/32.13、38 Phase 3、40 RAG | 隔离 PG18/pgvector、复用 020/023 边界、022/025 不构成 A 技术前置、真库与真实供应商分项取证、正式评测后批准生产 pin。 |

## Constitution Check

- 保持 Phase 3、现有 TypeScript/Bun/Vitest、PG18/pgvector、020 公共 embedding 与 023 公共 rerank。使用既有受权 bootstrap 和普通运行角色，无运行时扩展创建、提权、业务写入、专业批准、公共 API 或生产路由变更。
- 025 机制、完整 C、018 正式 Gold 和生产配置各按自身范围演进。021 真正适用的可行性证据、024 或等效共同准入实物只门控各自依赖的工作。权限、发布、Safety、Consent、Compliance 及 016/017 权威继续由现有边界执行。
- 026 当前没有生产写路径授权。验收表中的新测试/证据路径是候选验证入口。对应组冻结前核对实际路径、归属、分离审批和独立确切提交审阅。修改 042、共享模块、守卫、运行配置或 registry 皆须各自现行授权，权威冲突按 AGENTS.md 停止。当前草案没有确认新权威冲突。

## Design and Admission

### A. 独立机制

**表示。** 020 公共端口用受控工厂配置分别显式发出 `document` 和 `query`。本地关联输入顺序、精确内容/版本、尝试及实际请求，用公共 `EmbeddingItemResult.index` 校验归一化结果一一对应。`text_index` 只属于 020 私有供应商协议。端口给出请求标识、配置模型及修订标签、可选 echo 状态、envelope、输出种类、使用量/成本（可未知）和端点摘要。调用者为角色、输出参数、维度、坐标命名空间、映射及语料建立兼容记录。端点摘要不能替代完整表示身份，配置标签不能替代已观察修订。每个 chunk 的 dense 与 sparse 来自同一合格表示及输入位置。

对 sparse 验证索引唯一、非负安全整数、落在明确配置的表示范围内，权重有限且可表示为 Float32。拒绝非零下溢、溢出与空或全零向量。检查重复后才去确切零。dense 固定维度、Float32 有限，采用 cosine 时拒绝全零。端口允许的稀疏条目数、去确切零后的有效非零数和实际选用索引的上限分别核验。独立精确扫描要求有效非零数 1–16000，保留实际观测，超限不裁剪。不从 max index 推断词表规模或坐标原点。

**独立组技术参考。** 独立夹具固定 dense 1024（未用维度补零用于构造有效合成向量）与 sparse `D=1000000000`，采用隔离 PG18 精确扫描。dense cosine 相似度为 `1 - (document <=> query)`，sparse 内积为 `-(document <#> query)`。SQL 文本坐标使用 `i+1`，仅在 `0 ≤ i < D` 内接受。D 是内部表示容量，与模型词表大小独立。理由是初始样本小、可独立按 Float32 读回值复算，并直接对照已实证的数据库类型与算子。既有 Stage A 含 1024 dense、观测 sparse nnz 最大 502、坐标 13–110726，型别 16000/16001 与 HNSW 1000/1001 为边界探针。首次候选优先使用同一已测 PG18.6 / pgvector 0.8.7 隔离环境，PG/扩展、输出、角色或表示配置变化按影响重新验证真库与上游。HNSW 只在需要时另行提出并验证。在冻结前若真实配置或目标 DB 证据不支持参考值，调整提案并审阅。

**融合参考。** 两支各按相似度降序、稳定完整 ID 升序截取前 3。每支只对本窗口已观测分数 min–max 归一，单项或常数窗口中在场项记 1，缺席记 0。对窗口并集按两支归一值各 0.5 融合，先按合成分数降序，再按稳定完整 ID 升序。最多 4 项送 023，最多返回重排后的 2 项。这组小常数便于独立夹具覆盖跨窗、重叠、平局与最终截断，是独立组技术参考。集成和首次 Stage A 须以实际接缝及受审配置复核，生产和 Gold 另行决策。平局按预先约定的稳定 ID 序比较，数据库与离线 oracle 使用同一字节顺序。验证夹具须包含候选窗外以及融合截断项，避免样本规模掩盖上限。021 对同一配对子集的原型提供有限参考，本提案另须验证两支独立窗口。025 的 RRF 不参与。负分照常按相似度排序。精确全扫描参考中，非空准入全集与正窗口应在两支均产出候选，两支均完成才融合。支路零项证明不了有意义的单支零命中，按覆盖异常拒绝；若未来有已获准的稀疏命中契约，先修订和审阅。独立验证用手算 oracle。若候选 A、B、C 的 dense 相似度分别为 1、0.5、0，A、D、B 的 sparse 相似度分别为 6、3、0，期望融合 A=1、B=D=0.25、C=0，顺序 A/B/D/C。另测单项、常数支路、两支完成但候选窗外、实际空全集、同身份冲突及非有限值。

**T2602 配对双路精确排名。** 输入是隔离关系中的预声明准入 ID 全集及每个入选 ID 的版本、内容/source-set hash 和同配置 dense+sparse 行。先用该全集选出同一份配对行集，再分别计算两支距离和 top-K。已准入 ID 缺半表示、缺行、逻辑身份或配置不一致时整轮失败。禁止垫零或只用其余行。夹具至少含 6 个合格 ID 和一个两支均优于合格首位的未准入 ID，另构造同分跨截断、跨窗及空全集。参考计算从独立 fixture 读回的 Float32 权重求 cosine 与 sparse 内积，逐个核对两个 top-3 的 ID 和每项分数。dense 绝对误差 ≤1e-6，sparse 误差 ≤1e-6×max(1, abs(参考分数))。排序须逐项完全一致，按 ID 的 UTF-8 字节升序解真平局，误差界只用于分值断言。为消除舍入歧义，夹具刻意构造精确同分或分差大于该界的值。独立 oracle 无需导入 021 测试 helper 或调用待测 SQL。该临时数据语义证明有界技术链，真实准入和 RLS 验收仍在 T2605。

**T2603 纯函数输入。** 实现测试用候选 `fuseDenseSparseWindows(input)`。输入为一次尝试、query digest、准入全集身份、允许 ID → chunk/版本/content hash/source-set hash 的全表，以及配对表示配置身份。两个窗口各带上述同轮身份与唯一支路标签，每行仅含 ID、有限分数和相同来源绑定。由已核验的调用者产生当前准入和内容事实，纯函数核对两支头部、行的已知身份与跨支一致性。支路排序负责对完整准入行集评分并返回按分数和 ID 排序的正确 top-K。融合负责校验排序、精确 `min(3, N)` 长度、组内唯一性、全集成员和所有身份，不推断漏掉了哪个高分项。N 是实际资格确认后的全集大小，N=0 只接受两支均已成功完成且均为空，返回成功空候选。N>0 时零项、缺失和失败状态拒绝。任何数据不一致返回可区分的非成功结果，禁止输出部分候选。返回融合有序的最多 4 个唯一候选，仍由调用者负责 023 与当前授权复核。相同 ID 的合法跨支重叠合一。附加 oracle 用 N=5，dense 的 A/B/C 分数均为 2，sparse 的 A/D/E 分数均为 4。两个常数窗口的并集为 5，A=1，B/C/D/E=0.5，输出 A/B/C/D，E 在 cap=4 的同分边界被截断。此例只证明融合输入及截断，支路的真实覆盖由 T2602/05 独立证明。

**独立组文件及验证冻结。** T2602 仅允许 `tests/db/dense-sparse-hybrid-representation.test.ts` 与 `tests/evidence/dense-sparse-hybrid-representation.json`，测试和当前连接的 `pg_temp` 临时关系承载夹具、SQL 与独立参考，使用事务和 `ON COMMIT DROP` 或连接关闭清理，零生产模块、迁移、持久化、registry 或现有测试修改。T2603 仅允许 `tests/helpers/dense-sparse-hybrid-fusion-reference.ts` 与 `tests/ai/dense-sparse-hybrid-fusion.test.ts`，纯 helper 与独立 oracle 分文件，后者独立计算期望。两组都没有需要立即写生产模块的已证消费者。等 T2605 实际调用证实需要独立融合模块，才考虑计划专属 EXACT `apps/server/api/src/ai/dense-sparse-hybrid-retrieval/fusion.ts` 并单独登记和审阅。候选路径不授权写入。两组先由 Owner 准入 #255 与规划、完成独立 Audit 1，再只读核查实际改动范围和获得 Developer 授权。独立组不借用或变更其它切片的代码与证据。

T2602 使用 `pgvector/pgvector:0.8.7-pg18-trixie@sha256:5895949dfcdf308eb0cd31c950c93c14895c77f33fbedfecf1fa511ab1d4bcd2`，新建专用空库。按顺序只读挂载 `db/init/01-roles.sh` 与 `db/init/02-pgvector.sh` 到容器 `/docker-entrypoint-initdb.d/`，由管理员执行，不运行产品迁移。测试用已授权的 `xiaoshuyin_app` DSN，记录实际 inspect digest、PG server 和 extension 版本、当前角色 `NOSUPERUSER/NOBYPASSRLS`、无 public CREATE、临时关系确认及清理。正向命令为 `S26_PAIRED_PG_VERIFY=1 PGVECTOR_IMAGE_REF="$XIAOSHUYIN_S26_IMAGE" DATABASE_URL="$XIAOSHUYIN_S26_ISOLATED_APP_DSN" bunx vitest run tests/db/dense-sparse-hybrid-representation.test.ts`，两个变量均必须由该次隔离环境在调用前设置。默认不运行真实库用例，明确 opt-in 缺实物即失败，正向结果须确认全部目标用例执行、零 skip、零遗留临时关系和容器资源。隔离 DSN 和凭证不留证。T2603 命令为 `bunx vitest run tests/ai/dense-sparse-hybrid-fusion.test.ts`，要求零 skip。V01/V02 的局部机制结论不覆盖正式业务排序与 Stage A 端到端。

### B. 实际准入接缝与集成

原 spec 的 #168 OPEN 是 2026-11-30 起草时的历史快照，spec blob 保持原样。当前 [021 #168](https://github.com/pyxm1618/xiaoshuyin/pull/168) 已合入，Stage A merge 已通过 CI 46393381291，证据固定于 `384e7a44…` 的 `tests/evidence/sparsevec-readiness-stage-a.json`。实际明确 qwen3.7 dense+sparse 的 document/query 两次调用、同库 PG18.6 / vector 0.8.7、三条中文查询与清理。记录为该 Stage A 配置下可行性，未观察供应商模型 echo、生产 revision、词表界限或 Stage B/C。

**T2604 只读复核。** [#274](https://github.com/pyxm1618/xiaoshuyin/pull/274) 的独立 Audit 2 绑定 `f547c92db7c3f644d36dff1e32a528350ee107b7`，审核 SHA-256 `169f209a9bca370f728984dd1f663ea65d52ba4d33e5a70f3b1ace53f1422e80`。合入 main `3e9bdf70df447ce0e524766e70eef45bc1446cef` 与其树同为 `310b6e94cac3e8f82f6d208beaf3f2bff8f580dd`，对应 CI 46600730876、Spec Governance 46600730900。本次主线基线 `fad922f660d6a99a4b99601e651fefe6170fa7bd` 相比该合入点，四份 Authority、026 规划与规格、024/017 接缝、020/023、测试夹具和 CI 引导路径的差异为空。024 `admission.ts:37–77` 解析实际 assessment target、Scene package binding 和精确知识版本，再调用 017 `professional-knowledge-consumption.ts:414–533`。017 提供当前 RLS 事务、完整准入版本、不透明权威指纹与最早截止。指纹还绑定影响排除结果的权威证据。024 `projection.ts:19–46` 从原始已准入版本派生 JSON pointer、pointer hash、原文和 chunk hash，结合 package/knowledge 精确版本与 content/source-set hash。复用此入口及推导。042 dense-only fingerprint、持久向量和最终 Top Context 均不用。适用的 #168 mixed 配置是 021 可行性依据，尚无本链实证。

**事务内表示。** 《总体技术架构》§11.1 和《V1 技术设计》§13.2、§13.4、§13.6 要求 PostgreSQL 实际两类型与准入优先，初期优先正确性和可解释性。Spec Scope、FR-002/006、AS-05 要求有界同轮实测及可复算，未要求跨轮存储。将经验证配对通过绑定 `jsonb_to_recordset` 参数关系在同一 owner 回调内物化为 CTE 并转 `vector(1024)`/`sparsevec(1000000000)`。先按当前完整准入全集逐项核验每 ID 恰有一行、无额外行、绑定一致，再从同一配对关系分支精确评分和截断。查询向量同样绑定并显式转型。两个分支独立 top-3，按稳定 ASCII 完整 ID 的 `COLLATE "C"` 升序解真平局。测试核对转型读回、覆盖、分数和排序。无 TEMP DDL、持久存储、迁移、索引、ACL 或额外扩展，事务外获取向量。扩大到持久化或运行时需另行评审和归属。

**参数及身份。** 显式技术入口 `retrieveDenseSparseHybrid` 接收既有 owner 输入、获准的合成 scope 与精确外发许可、按同一不可变配置装配的两个公开 020 端口和独立 023 端口。一个 query，最多 8 个已准入 chunk，单个 document 批次，文本上限取两个角色配置的最小值。020 配置须容纳整批，超界整体 BLOCKED。沿用 §A 的 1024、D、Float32 边界、cosine、内积、负分、top-3×2、0.5/0.5 min–max、融合前 4 和重排后 2、平局以及分值误差。采用实际 021 验证的 qwen3.7 混合参数，公共 `dense+sparse` 输出。兼容指纹绑定端点、模型与配置标签、实际输出参数、维度、坐标原点和编码。两个角色仅角色差异，调用指纹另含角色及各自物理策略。观察到的模型 echo 和未知版本分记。ID 采用 Scene/package/knowledge 精确版本、content/source-set hash、scheme v1、pointer/hash 和 chunk hash 的无歧义序列化摘要，逐项比较原始字段。按稳定 ID 固定提交顺序。同一 item 的 dense 和 sparse 必须一起通过请求 ID、配置/输出/envelope、公共 index 双射、原输入 bytes 与两个 Float32 半表示校验，产生配对摘要。绑定 attempt、scope、query digest、owner 指纹、完整 corpus 摘要、角色及有序 payload digest。拒绝缺半、错配、同 ID 异源、混轮、溢出/非零下溢、全零、非法坐标及稀疏条数。原文 bytes 保持不变。

**实际文件。**

| 路径 | 职责 |
|---|---|
| `apps/server/api/src/ai/dense-sparse-hybrid-retrieval/retrieval.ts` | 共享 owner 回调、许可、公开端口编排、状态与释放。 |
| `apps/server/api/src/ai/dense-sparse-hybrid-retrieval/representation.ts` | 配对/配置校验及同事务可复算参数排名。 |
| `apps/server/api/src/ai/dense-sparse-hybrid-retrieval/fusion.ts` | 实际调用的纯双窗融合。以 T2603 为独立参考且无 tests 依赖。 |
| `tests/integration/dense-sparse-hybrid-retrieval.test.ts` | T2605 真库、确定性端口及并发。 |
| `tests/ai/dense-sparse-hybrid-retrieval-live.test.ts`、`tests/fixtures/dense-sparse-hybrid-stage-a.json` | T2606 真实端口及唯一合成语料/期望清单。 |
| `tests/evidence/dense-sparse-hybrid-integration-admission.json`、`tests/evidence/dense-sparse-hybrid-stage-a.json` | T2604 接缝复核、T2606 实际脱敏取证。 |
| `.specify/change-bindings/026-dense-sparse-hybrid-retrieval-foundation.json` | 仅实际实现 PR 的有限改动声明。 |

三个生产文件各须独立预合入的 EXACT ownership 给本 Feature，与 §A 的四个机制文件共同限定后续实现范围。技术入口仅由两项验证显式调用。既有 route、配置、port、权威、共享代码、CI 与 registry 超出实现范围。

### C. 同轮外发、失败与结果

1. **共同发起边界。** 每次新 020/023 逻辑请求前重新取得 owner 当前 RLS 决定，比较完整权威 fingerprint、corpus、scope、配置及准确有序载荷。许可绑定目的、attempt、接收端点、角色、该次实际 payload digest、物理策略与期限。取 owner、用途、试验与精确许可的最早期限，在回调内用 DB `clock_timestamp()`，owner 事务成功提交后，在同一数据库重新采 `clock_timestamp()`，用采样查询发出前的 `performance.now()` 锚定保守推进的数据库时间（整个往返及后续排程延迟均计入）。在调用边界以此检查所有期限与余量，从最终检查到同步进入端口无 await。时钟不可用即阻断。在正常逻辑发起前要求 1,000 ms 的最小调度余量，并由测试物理边界按单调时钟将该余量落实为发起上限及剩余最坏物理窗。020 覆盖实际配置的 `totalBudgetMs` 及 maxAttempts、timeout、退避策略。023 至少覆盖当前 2×10,000 ms + 1,000 ms 及调度余量。受信配置/实际 port 不能绑定、期限不足、调度超界、仅允一次发送或要求逐次重新授权而 port 无此保证，发起前 BLOCKED，逻辑/物理计数均零。020 由公共 `createEmbeddingProvider({ env }, { now })` 注入保守推进的时钟；在真实适配器调用起点和每次 transport 尝试前检查，适配器按剩余预算限制 timeout，沿用已有同载荷重试。023 由公共 `createReranker({ baseUrl })` 装配，复用固定 timeout、次数和退避。在隔离 Stage A 测试内先安装、核验同一个 `globalThis.fetch` 物理守卫，再创建默认真实 transport 的两个公开 020 和公开 023。020 默认 transport 动态读取 `globalThis.fetch`，023 在构造时捕获，禁止替换适配器或调用私有模块。测试使用受批 manifest 和已独立复算的 rerank 次序预先构造预期 UTF-8 序列化 bytes，逐次核对真实 `init.body` 每字节相同，覆盖实际字段、字段序、字段值和候选顺序。逐次确认准确 URL（含 path）、POST、对应阶段的重定向策略（020 document/query 为 `redirect: 'error'`，023 rerank 为 `redirect: 'manual'` 且 3xx 由适配器终止）、原 signal 未取消、当前阶段、同一载荷、发送次数和剩余绝对期限。从本阶段提交后准入检查到首个物理发送最多 1,000 ms。后续只容许原适配器在该次绝对预算内触发的有界重试，逐次检查从首发授权时点锁定的流程硬截止和仍可覆盖本物理 timeout 的剩余窗口。任一边界不符则同步拒绝，不转发原始 fetch。通过后从最后边界到调用原 fetch 无 await，原 Request/init 完整原样传递，保留方法、redirect 策略、signal 及适配器 timeout/退避。收到 3xx 不跟随，守卫不产生独立请求或重试。其他目标和重复执行整链一律拒绝。先用无网络 canary 和本地 fetch 替身计数，证明两个真实 transport 路径均经守卫，分别接纳 document/query 的 error 和 rerank 的 manual，禁止策略调换、follow、未预期阶段或跳转后继续发起，023 模拟 3xx 只观测原请求且无跟随、无重试；任何不匹配对原 fetch 转发为零。缺失或失效时实际发送为零。发起前无许可记录 0 逻辑/0 物理。已发起逻辑但守卫拒绝转发则记录逻辑已启动、物理拒绝以及实际物理次数，不混为前置拒绝。
2. **Document 和 query。** 资料完整为空时也由 owner 完整当前决定确认，并用相同提交后保守 DB 时间检查 owner/用途/本轮期限。从最后检查到同步形成确认空结果无 await，零供应商调用。非空首先发有唯一 ID 的 document 批次，复核新 owner 决定及本轮身份后才可发唯一 query 请求。query 返回后排名前再次读 owner。在途失效回包丢弃，禁止该轮后续逻辑调用，原适配器有限同内容重试和已发请求单独记账。
3. **排名、实际载荷许可与释放。** 在新的 owner 回调，重新派生当前完整 corpus，与 original scope/query、权威指纹及全部配对逐项核对，同一回调执行完整覆盖和两支 SQL，校验各窗 `min(3,N)` 和确定性顺序，再融合。023 前另取新的 owner 回调，根据已准入原文重新构造融合候选的有序 ID/原文、query、固定 instruction，与待发 payload 和 023 配置指纹逐项比较并重新取得准确许可。事务成功结束后只调用一次逻辑 023。检查 provider、模型、调用绑定、有效 provider request ID、ID 双射、连续名次、有限且有序分数，按验实排序取最多 2。最后在另一次 owner 回调重验完整 roster/权威指纹、已提交的准确载荷、各候选来源及全部已用许可。除 owner 末端 DB 时间外，提交后按第 1 步再取保守推进的 DB 时间，确认最早有效期限。从最后核验到同步交付无 await。
**同轮所有已用许可。** 仅显式注入按角色区分的 `readDocumentPermission(tx, request)`、`readQueryPermission(tx, request)`、`readRerankPermission(tx, request)`；在 owner 回调同一事务内读取当前批准和 source rights，读者只读、无外部调用、无默认批准、无授权签发或业务规则。范围来自现有 owner 与独立已批准的合成试验清单。保存每次准确请求及许可回执的不可变副本，包含 proof/permission 引用和 revision、准确 bytes digest、批准用途/端点/物理预算、每项来源身份/权利及 revision、有效区间和最早截止。document 后和 query 前比较 document 回执，query 后及排名和 rerank 前比较 document + query 回执，023 返回和最后释放比较全部三个回执。同时重新取得当前阶段准确 payload 的许可。每次以原始准确请求从新 owner 回调重读，任何缺失、拒绝、撤回、版本、来源权利、有效期或内容变化使整轮失效，即便 admitted roster/owner fingerprint 未变。所有已用回执与当前 owner、用途、试验及新请求回执的期限都参与提交后的最早截止。无已用回执的空全集适用同一 owner 时间边界。结果明确记录已读到的最新决定和已知过期，事务结束后的未知外部撤回不能被声称具有原子拦截保证。

4. **失败与拒绝控制。** 确认空、明确无权、未知/缺条件、数据冲突、真实 DB/供应商失败和已失效分别验收。上游保护性错误若无法细分，只记录保护性中止及受控场景原因。失败不携带部分或陈旧结果。错误场景/阶段/年龄/适用性/版本、未发布、越权和遗漏/伪造/重放/错配均有可重复负例。用已知合成拒绝控制仅在本地 oracle 赋两支高分，证明加入会改变窗口且该项从未外发。业务接口及证据不披露拒绝身份。包括排除 reviewer 变化但 admitted roster 与 aggregate deadline 不变时的撤回，并检查零后续逻辑发送及零陈旧释放。

### D. 真库、Stage A 与归档

**共同环境和隔离夹具。** 遵循 #274 `tests/db/dense-retrieval.integration.test.ts`，从 stock 已准备的专用 PG18 服务新建一个命名唯一、以 `xiaoshuyin_migrator` 为 owner 的 scratch 数据库，复用既有 01/02 bootstrap 角色及预置 pgvector 的 `template1`。本地以 §A 固定镜像启动，既有 01 初始化登录角色，02 分别为专用控制库和 template1 初始化扩展。Hosted 直接使用 canonical 作业已完成的同两库 bootstrap。控制库只作 provision/清理跳板，管理员、迁移者及 runtime DSN 经解析验证指向同一处已知主机与端口、各自准确角色及准确 scratch DB，各角色启用既有权限。测试对 scratch 应用当前全部迁移 `bun run db:migrate`，在私有测试环境持有精确的 `PROFESSIONAL_KNOWLEDGE_COMMIT_KEY_ID` 和 32-byte 合成随机 key，用该 scratch 管理员 DSN 按现有入口运行 `node db/operations/provision-professional-knowledge-commit-key.mjs install`，且不给运行角色管理员凭证。同一 key 由应用及 fixture 仅从环境使用，日志/证据不输出；本地生成临时值，hosted 用 canonical 已注入的合成 key。以已有 `tests/setup/safety.ts` 的 `createSafetyFixture` 和 #274 测试模式建立唯一前缀的 synthetic owner/reviewer、family/case/assessment target、场景绑定和有效 reviewer Staff，依真实 017 知识 source/version、实际发布、proof 与 scoped synthetic qualification 路径建可准入版本；测试的证明提供者只读取本次准确的合成证明。以普通角色真实跑 owner RLS。将 fixture pool 指向 scratch 后立即恢复原环境，CLI 退出和异常均关 app/pool，并验证只删除本次新建的 scratch 数据库。本地再清理本次容器和卷。

**仅测试的许可与来源权利。** 在已验证 scratch 库，由管理员建 `s26_test.processing_receipts`，每条以 `(attempt_id, family_id, case_id, actor_account_id, target_person_id, role, payload_sha256, source_version_id)` 为唯一键。文档/重排按准确合成来源版本写独立行，query 用固定非来源标记（专用非业务 UUID）；列另含 proof_ref、permission_revision、source_right_ref、source_right_revision、purpose、endpoint_hash、policy_sha256、allowed、valid_from、valid_until。管理员仅授 app schema USAGE 和表 SELECT，无写或建表权。只读 reader 在 owner 的实际事务与普通角色中用完整 scope、role、payload 及准确预期 source 版本集合做绑定参数 SELECT，要求完整唯一集合、当前有效与全部 receipt 值对应。无权限时不给默认回执。该关系只提供合成试验许可，从不参与或绕过 017/024 的业务准入，表只存在 scratch，随库删除。负例管理员在独立事务对已知确实存在的合成目标执行带完整键、已有 revision 和已知正向状态谓词的 UPDATE，先核对目标及预期行数为 1，验证返回 1 否则回滚。不得更改 owner 业务记录来伪造同 cohort 的权限变更。

**Hosted CI。** 现有 `.github/workflows/ci.yml` canonical verify-all 已用相同定版 PG18/pgvector 镜像、01/02 bootstrap、当前迁移及独立的 017 commit key。T2605 使用 workflow 提供的 DSN、角色和 `PGVECTOR_ENVIRONMENT_KIND=CI_INTEGRATION` 在默认全套实际执行，无需新配置、外部访问或本地 opt-in；在该 workflow 下缺类型、app 角色、017 权威前置或测试资源应失败，其中类型以当前目录的 `vector`/`sparsevec` 和实际绑定查询确认。T2603 默认执行。T2602 的独立专用临时库探针保持 §A opt-in、T2606 真实端口保持 §D opt-in，二者默认 skip 不计实证。用 canonical Vitest 结果和日志核对实际 T2605 文件、测试名及零 skip。普通非 CI 本地正向执行使用下方 opt-in。DSN 参数指本地 stock 专用服务的控制库，测试派生 scratch 三 DSN。现有 fixture 的非真实 `IDENTITY_BINDING_SECRET`、`IDENTITY_BINDING_CONTEXT_TTL_SECONDS`、`IDENTITY_BINDING_ATTEMPT_TTL_SECONDS`、`IDENTITY_BINDING_PAIRING_TTL_SECONDS`、`PARTICIPATION_INVITE_TTL_SECONDS`、`PARTICIPATION_INVITE_TOKEN_SECRET` 和专业 commit key 按 canonical 作业名设于私有本地环境；真实 Stage A 另需按批准注入现行公开 port 配置和凭证，缺条件失败。

**T2605。** 真库接同一 017/024，确定性端口夹具逐项记录准确 payload、逻辑和物理计数。独立计算对照 PG 读回、两窗、融合及实际候选截取，故障注入覆盖 §C 和窗口/cap 截断。分别暂停 document、query、rank、rerank 验证时间/权限/版本变化。以真实 PostgreSQL 事务和仅测试的提交观察点，在 owner 最后一条授权事务实际 COMMIT 后、发送或结果交付前暂停至数据库越过最早截止，断言零后续逻辑/物理发送及零陈旧输出，覆盖非空和确认空路径。用另一受控事务修改来源权利 revision、撤回或缩短许可有效期，保持 owner admitted cohort、权威 fingerprint 与内容一致，分别在 document 回包之后、rerank 前及 release 的下一次真实 owner 回调前注入。断言旧回执即使此前可用也被拒，且发生在发起前时无新增发送，发生在 rerank 在途时零释放。要求目标测试全部执行，零 skip。

```sh
S26_INTEGRATION_PG_VERIFY=1 PGVECTOR_IMAGE_REF="$XIAOSHUYIN_S26_IMAGE" TEST_ADMIN_DATABASE_URL="$XIAOSHUYIN_S26_ISOLATED_ADMIN_DSN" MIGRATION_DATABASE_URL="$XIAOSHUYIN_S26_ISOLATED_MIGRATOR_DSN" DATABASE_URL="$XIAOSHUYIN_S26_ISOLATED_APP_DSN" bunx vitest run tests/integration/dense-sparse-hybrid-retrieval.test.ts
```

**T2606。** 独立批准并固定 subject 与唯一尝试、一个中文非个人合成 query、六条分别来自已批准版本的单 chunk 中文合成资料、一项仅本地的拒绝控制、bytes/hash、确切 instruction 和 rerank 有序派生规则，及每个真实端点、期限、费用、次数和有限物理重试范围。一个六项 document 批次、一个 query、最多四项候选的一次逻辑 rerank。文档、查询分别锁定 020 每次 10,000 ms、最多 2 次、总预算 21,000 ms、基本退避 250 ms。023 固定每次 10,000 ms、最多 2 次、间隔 1,000 ms。三段每段按 22,000 ms 预算校验（含 1,000 ms 调度余量），最多 6 次物理发送。每段之外的数据库时间从总试验绝对截止扣除。独立 oracle 在同次尝试用真实 020 规范化输出和 PG Float32 读回计算两窗和融合，并用 023 实际位置/分数及真实有序提交项复算结果，上游模型分数无预设。暂存受控证据，输出最小安全字段并核对清理。当前批准、manifest hash、实际访问和证据留存范围待确认。Vitest 单个真实链用例明确设置 `240_000` ms 上限。受批的绝对试验截止必须早于该超时，预留至少 30 秒供恢复 fetch、关闭 app/pools、删除 scratch 库及证据归档。在该时限前停止新请求，已发请求沿原 timeout/signal 收束，仅用一次调用链。所有路径用 finally 清理，逐项记录实际清理与失败，没清理即验证失败。不得再调用一整轮来补证。缺条件时 BLOCKED/NOT_VERIFIED。一次批准仅执行一次逻辑链，整体重试需新批准。成功后以独立复核过的 exact subject 追加脱敏证据，记录 subject 与 evidence commit 各自身份、角色、版本、配置、调用及清理结果。Gold 与生产各自记 `NOT_EVALUATED`。

```sh
S26_STAGE_A_VERIFY=1 S26_STAGE_A_APPROVAL_PATH="$XIAOSHUYIN_S26_APPROVAL" S26_STAGE_A_EVIDENCE_PATH="$XIAOSHUYIN_S26_STAGED_EVIDENCE" PGVECTOR_IMAGE_REF="$XIAOSHUYIN_S26_IMAGE" TEST_ADMIN_DATABASE_URL="$XIAOSHUYIN_S26_ISOLATED_ADMIN_DSN" MIGRATION_DATABASE_URL="$XIAOSHUYIN_S26_ISOLATED_MIGRATOR_DSN" DATABASE_URL="$XIAOSHUYIN_S26_ISOLATED_APP_DSN" bunx vitest run tests/ai/dense-sparse-hybrid-retrieval-live.test.ts
```

**同一个实现 PR。** 保留 #263 `bc12cf0274e6e836706f3f0916667a0c2caedb87` 的四个机制文件为候选，经检查后随最终实现实际 delta 交付 T2602/03；在集成候选重新跑正向验证。现有 `FEATURE_IMPLEMENTATION` 要求一个实际实现 PR delta 同含 spec/tasks 及证明文件，与冻结规格不合。Schema v4 `POST_MERGE_CLOSEOUT` 每 Feature 只允许一个 PLANNING（#255 确有 spec/tasks delta；本次规划补订 head 单独审阅，REQ/VERIFY 相同）、一个 GOVERNANCE（先合入实际归属）、一个 IMPLEMENTATION（必须含实际 owned production delta 与 change binding）；只有四个测试/证据文件的 #263 不能担任 IMPLEMENTATION。若提前划给独立 PR，后续仅可用预授权 `TREE` 验证路径的精确 blob 在最终集成 head 验证，#263 无法成为第四来源或直接登记其 exact-head CI。采用同一实现 PR 保留实际 DELTA。现有 T2601/07 脚本在后续有限预注册时可按准确 `TREE` blob 绑定。完成真实合入后另行预注册真实三来源，独立 closeout PR 以准确 REQ/VERIFY、来源 PR/head/merge、路径、实际 CI 和证据归档；禁止同改动自授权。本次仅规划。

## Verification Plan

| 验证 | 验收、任务与所需证据 |
|---|---|
| V01 表示与真库 | FR-002/FR-004，AS-02/AS-03，SC-001/SC-002；T2602。独立合成坐标与 Float32 oracle、同一临时准入配对集真实 PG18 的两支 top-K 与分值、错维度/条目数/空全零/不合法坐标、未经授权的运行角色操作。记录环境及清理。 |
| V02 纯融合参考 | FR-003/FR-004，AS-02/AS-03，SC-001/SC-002；T2603。独立常数和手算比较，限定窗口与稳定平局，输入身份/覆盖验证，按参考输出有界唯一候选。 |
| V03 最小实物接缝与准入 | FR-001/FR-002/FR-005，AS-01/AS-04，SC-001/SC-002；T2604/T2605。当前已合入实物、独立审阅、权限和 scope；真实业务夹具检查两支排序前资格、精确来源、RLS/撤回和版本。 |
| V04 同轮行为和重排 | FR-003/FR-004/FR-005，AS-02/AS-03/AS-04，SC-001/SC-002；T2605。控制逻辑调用与物理尝试计数、回包身份及排序、资格并发失效、零候选与各类非成功不混淆。用合成请求和确定性端口夹具，真供应商留 V05。 |
| V05 端到端 Stage A | FR-006，AS-05，SC-003；T2606。以一个尝试关联获准合成语料和精确配置、同环境 PG18/两类型、实际 020 两角色及 023、权限与范围核查、独立核算、清理。离线/真库/embedding/rerank/整链/Gold/生产状态分别记录，缺失不写通过。 |
| V06 变更与收敛 | 全部 FR、AS、SC；T2601/T2607。按范围调取新 main、已审阅规划与 ownership，复查实际 diff、守卫、governance、CI 和独立 Audit 2。实际合入后依现行 task-evidence 验证器闭环。 |

Stage A 证据绑定 subject/head、尝试 ID/时间、环境与 PG/扩展/角色、fixture/config 摘要、授权用途和范围、精确版本/corpus/chunk、020/023 规范化信息、两支排名与分值、融合、最终截取的独立参考及清理。原文或数值仅在确有独立复核需要并获准时纳入受控证据。已观测供应商模型与仅配置版本分记，成本缺失保持 `UNKNOWN`。运行命令及环境见 §D。记录 `PASS`、`FAIL`、`BLOCKED` 或 `NOT_VERIFIED` 与缺项原因，未执行正式 Gold 或生产以 `NOT_EVALUATED` 单列。

独立组文件和技术参数已在本次修订明确，仍待独立 Audit 1、规划准入及执行授权。依赖组实物已定位，集成补订待独立 Audit 1、适用 ownership 与开发授权。真实技术 Gating 使用现有 required checks 及精确 CI，不调用生产或临时 provider 证明规划。合并权归 Owner。

后续获准实现按实际任务入口运行 targeted Vitest。完整交付运行 `node scripts/verify-all.mjs`、`bun run typecheck`、`bun run guard:static` 与仓库的 spec/change governance；核对实际 CI / Spec Governance runs、要求执行的 DB 用例和 artifact。任何正向真库或外部验证若被跳过，标记对应证据 `NOT_VERIFIED`。草案只执行档案与 diff 验证。
