# Implementation Plan: Slice 26 — Candidate A 密集与稀疏混合检索基础

**状态**：DRAFT。供审阅，分组冻结与开发准入尚未完成。
**规格**：[Spec](./spec.md)，PR #255 head `298ad585a06e6c337b4205912be64f6f42aca31c`，blob `5fc1579fa2ead61602ee2608e463191cb6724b94`。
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

在 T2604 核验实际合入并独立审阅的 024/017 或等效接缝。需证明同一次尝试能组合完整、当前的 Authorization → Published → Scenario → Stage → Age / Applicability → Version，实际约束同时适用于双支；可确定稳定 chunk、package/knowledge 精确版本、内容和 source-set（含 hash）及文本，可在排序前观察拒绝项与覆盖，可在发起外发或交付前重新核验并拒绝陈旧结果。#250 当前 Draft `2d52af71…` 的 `projection.ts` 提供 v1 chunk pointer/hash 候选。其 `denseConfigFingerprint` 固定为 `dense`，042 只存 document vector，RLS 的基础用途和版本守卫本身不能表明完整场景准入。T2403 / [#252](https://github.com/pyxm1618/xiaoshuyin/pull/252) 相关能力未取得已合入可复核的接缝证据。

若采用 024 的排序或物化向量，先证明其表示与 A 的配对 dense+sparse 响应在同模型、版本/配置、角色、维度及同文档源身份下相容。现有 dense-only 记录及最终 Top Context 各自不能替代完整 A 表示。也可经定向审阅采用同一权威准入接缝配 A 独立双表示，依据真正合入契约冻结具体适配边界、生产路径和必要的持久化/迁移。接缝或实际兼容性缺失时，阻断对应集成。Plan 选型阶段不得为了复用而另造业务准入、放宽 042、推定共同写权或等待无关 C/B/Gold 工作。

### C. 同轮外发、失败与结果

每次新发起的 020/023 逻辑调用前，核验目的、当前权限和本次确切非个人合成载荷的许可。许可须覆盖有界同内容重试。若许可只允许一次物理发送或要求每次物理发送前重新核验而端口不保证，发起前阻断，两个计数均为零。发现授权、版本或证据漂移后禁止该轮后续新逻辑调用、丢弃在途过期回包且禁止结果释放。不承诺撤回已送出请求，已发内部尝试另记。保存最小证据。真实家庭与未成年人字段、凭证不进入数据或日志。

授权、资格和覆盖均确证且全集空时成功返回受控空态，023 为零。分别验证明确无权、缺前提未知/阻断、输入冲突、执行失败和途中失效。非空融合只发起一次逻辑 023，请求 ID 唯一；归一化 ID 对融合提交集双射，分数有限，名次连续，使用实际重排顺序截断。验证 high-match 拒绝项、重复或伪造候选、缺项/多项、陈旧结果、ID 来源冲突、不完整投影和真实网络/DB 错误，无部分成功、B/C fallback 或新业务决定。

## Verification Plan

| 验证 | 验收、任务与所需证据 |
|---|---|
| V01 表示与真库 | FR-002/FR-004，AS-02/AS-03，SC-001/SC-002；T2602。独立合成坐标与 Float32 oracle、同一临时准入配对集真实 PG18 的两支 top-K 与分值、错维度/条目数/空全零/不合法坐标、未经授权的运行角色操作。记录环境及清理。 |
| V02 纯融合参考 | FR-003/FR-004，AS-02/AS-03，SC-001/SC-002；T2603。独立常数和手算比较，限定窗口与稳定平局，输入身份/覆盖验证，按参考输出有界唯一候选。 |
| V03 最小实物接缝与准入 | FR-001/FR-002/FR-005，AS-01/AS-04，SC-001/SC-002；T2604/T2605。当前已合入实物、独立审阅、权限和 scope；真实业务夹具检查两支排序前资格、精确来源、RLS/撤回和版本。 |
| V04 同轮行为和重排 | FR-003/FR-004/FR-005，AS-02/AS-03/AS-04，SC-001/SC-002；T2605。控制逻辑调用与物理尝试计数、回包身份及排序、资格并发失效、零候选与各类非成功不混淆。用合成请求和确定性端口夹具，真供应商留 V05。 |
| V05 端到端 Stage A | FR-006，AS-05，SC-003；T2606。以一个尝试关联获准合成语料和精确配置、同环境 PG18/两类型、实际 020 两角色及 023、权限与范围核查、独立核算、清理。离线/真库/embedding/rerank/整链/Gold/生产状态分别记录，缺失不写通过。 |
| V06 变更与收敛 | 全部 FR、AS、SC；T2601/T2607。按范围调取新 main、已审阅规划与 ownership，复查实际 diff、守卫、governance、CI 和独立 Audit 2。实际合入后依现行 task-evidence 验证器闭环。 |

Stage A 证据绑定 subject/head、尝试 ID/时间、环境与 PG/扩展/角色、fixture/config 摘要、授权用途和范围、精确版本/corpus/chunk、020/023 规范化信息、两支排名与分值、融合、最终截取的独立参考及清理。原文或数值仅在确有独立复核需要并获准时纳入受控证据。已观测供应商模型与仅配置版本分记，成本缺失保持 `UNKNOWN`。运行命令与真实环境须在该组定向冻结后实施。记录 `PASS`、`FAIL`、`BLOCKED` 或 `NOT_VERIFIED` 与缺项原因，未执行正式 Gold 或生产以 `NOT_EVALUATED` 单列。

独立组文件和技术参数已在本次修订明确，仍待独立 Audit 1、规划准入及执行授权。依赖组尚缺 T2604 实物、集成定向冻结、适用 ownership 与开发授权。真实技术 Gating 使用现有 required checks 及精确 CI，不调用生产或临时 provider 证明规划。合并权归 Owner。

后续获准实现按实际任务入口运行 targeted Vitest。完整交付运行 `node scripts/verify-all.mjs`、`bun run typecheck`、`bun run guard:static` 与仓库的 spec/change governance；核对实际 CI / Spec Governance runs、要求执行的 DB 用例和 artifact。任何正向真库或外部验证若被跳过，标记对应证据 `NOT_VERIFIED`。草案只执行档案与 diff 验证。
