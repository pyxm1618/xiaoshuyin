# Feature Specification: Slice 25 — Candidate B 词法混合检索基础

**Feature Directory**: `specs/025-lexical-hybrid-retrieval-foundation`  
**Created**: 2026-11-29  
**Status**: FROZEN SPEC — Specify / Clarify（写入时待独立审阅）  
**V1 Phase**: Phase 3 — 专业知识与 AI  
**GitHub 基线**: [main `cb77a57b5cba035db5706621d10f1ab8da88d766`](https://github.com/pyxm1618/xiaoshuyin/commit/cb77a57b5cba035db5706621d10f1ab8da88d766)

> 本规格投影 Phase 3 的 Candidate B。交付边界是内部技术检索链：可独立复算输入、两支排名、RRF 和最终截取，并核验真实 023 归一化回包。当前授权限于规格。技术验证、专业批准、正式评测与生产启用各有证据要求。

## Upstream Traceability

| Upstream ID / Section | Source | 本切片落实的约束 |
|---|---|---|
| §25 | [总产品需求](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/%E6%80%BB%E4%BA%A7%E5%93%81%E9%9C%80%E6%B1%82.md#L1045-L1053) | 保留专业材料的来源、适用/排除、风险和版本；技术试验不产生专业批准。 |
| §11.1、§11.4–11.5 | [总体技术架构](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/%E6%80%BB%E4%BD%93%E6%8A%80%E6%9C%AF%E6%9E%B6%E6%9E%84.md#L461-L505) · [候选及模型边界](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/%E6%80%BB%E4%BD%93%E6%8A%80%E6%9C%AF%E6%9E%B6%E6%9E%84.md#L535-L562) | B 是 dense + pg_jieba + 专业词典 → RRF → qwen3-rerank；C 保留作对照，同一 Gold Dataset 决定生产方案。 |
| V1-C20/C21、C25、C37、C39/C41、V1-X01 | [V1 产品需求](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E4%BA%A7%E5%93%81%E9%9C%80%E6%B1%82.md#L6006-L6027) · [V1-X01](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E4%BA%A7%E5%93%81%E9%9C%80%E6%B1%82.md#L6034-L6038) | 按真实授权用途检索，仅消费当前适用且已发布的专业内容。遵守同意、合规、安全、未成年人及 Intervention 约束。 |
| V1-C03、C24、C27/C28、V1-X11/X14 | [V1 产品需求](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E4%BA%A7%E5%93%81%E9%9C%80%E6%B1%82.md#L5985-L5990) · [C24–C28](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E4%BA%A7%E5%93%81%E9%9C%80%E6%B1%82.md#L6010-L6014) · [X11–X14](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E4%BA%A7%E5%93%81%E9%9C%80%E6%B1%82.md#L6048-L6051) | 区分已证实为空、未知、冲突和实际失败；技术排名无业务权力；成本与真实能力须有证据。 |
| 专业审核、专业 Gold 标签 | [V1 产品需求](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E4%BA%A7%E5%93%81%E9%9C%80%E6%B1%82.md#L5345-L5363) · [总体技术架构 §19A.2](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/%E6%80%BB%E4%BD%93%E6%8A%80%E6%9C%AF%E6%9E%B6%E6%9E%84.md#L1158-L1191) | 正式专业内容与 Gold 标签绑定真实获准的人员、资质、对象和版本。 |
| §4.2、§9/§9.1、§13、§32、§38 Phase 3、§40 | [V1 技术设计 · 环境](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E6%8A%80%E6%9C%AF%E8%AE%BE%E8%AE%A1.md#L355-L371) · [授权及 RLS](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E6%8A%80%E6%9C%AF%E8%AE%BE%E8%AE%A1.md#L1319-L1407) · [RAG](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E6%8A%80%E6%9C%AF%E8%AE%BE%E8%AE%A1.md#L2376-L2525) · [Eval](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E6%8A%80%E6%9C%AF%E8%AE%BE%E8%AE%A1.md#L4221-L4229) · [Phase 3](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E6%8A%80%E6%9C%AF%E8%AE%BE%E8%AE%A1.md#L4756-L4777) · [上线门槛](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E6%8A%80%E6%9C%AF%E8%AE%BE%E8%AE%A1.md#L4992-L5004) | PG18 真库验证；两支先筛后排，RRF 后重排；正式评测与固定版本留给上线流程。 |

发现无法追溯的产品或架构决策时，标记 `NEEDS UPSTREAM DECISION` 并停止受影响步骤。 [AGENTS.md](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/AGENTS.md#L36-L80)

## Scope

### In Scope

- 使用同一已验证的准入全集、Query 和稳定 chunk 身份，分别形成重排前的 dense 与词法有界排名。Dense 路径通过合入的 024 预排名接缝及 020 公共端口使用 qwen3.7-text-embedding dense；词法路径使用 pg_jieba 和有可追溯使用许可的测试词典。
- 在同一轮尝试内通过 RRF 合并排名，经 023 公共端口调用 qwen3-rerank 后返回有界候选和可复核来源。验证只用明确获准的非个人语料。试验配置不构成生产模型或版本固定证据。

### Out of Scope

- A、C 实现和 018 正式 Gold Dataset 的创建、专业标签、评测与发布；正式专业词典审批、生产路由与模型选定、上线、API/FE、Context Builder、AI Task Runtime、Family Memory、业务写入、专业审核或 Intervention 权威。
- 独立搜索服务、`pg_textsearch`（DEFERRED）、新供应商协议、额外检索方案及 V2–V5 能力。

### Non-Goals

- 复制知识或资格逻辑、重建 chunk/向量存储、将 C 已重排的 Top Context 当作 dense 输入、强制抽象公共模块、并行接手 024 或其他现有后端。
- 固定生产词典、调参或设定专业相关性阈值。运行时无安装扩展、提权或执行迁移的权限；确需新环境或持久化路径时，先独立完成归属和变更治理。

## User Scenarios & Testing

### User Story 1 — 技术评测获得可追溯的 Candidate B 结果（P1）

后续评测人员可以对同一受控语料独立复算 B 的输入、两支排名、RRF 和最终截取，核查真实 023 归一化回包的 ID、顺序和分数，并辨认每个候选的准入 chunk、版本和来源。模型内部排序和专业相关性不属于复算结论。**Upstream IDs**：V1-C21、C27、V1-X01、V1 技术设计 §13.2/§13.4。**Independent Test**：预声明非个人语料、查询、词典和预期候选身份，以隔离 PG18 和独立 RRF 计算验证。详细证据见下表。

## Acceptance Scenarios

| ID | Given / When / Then | Upstream |
|---|---|---|
| AS-01 | 同一准入全集内有两支重叠项、dense 专有项和不在 dense 窗口内的词法命中项，另有未准入的高匹配项；两支分别先筛后排。词法可以召回准入且位于 dense 窗口之外的项；高匹配的未准入项不得影响打分、占用窗口或进入重排。 | V1-C20/C21、C25、C37、V1-X01；§13.4 |
| AS-02 | 两支均完成；稳定 ID 的同一 chunk 合为一项，排名贡献可独立复算。融合在前，随后一次逻辑重排提交有界且唯一的 ID 集；校验回包与提交身份一一对应、名次连续且分数有限，再按有效重排顺序输出可追溯的有界子集。 | V1-C24、C28；§13.2/§13.4 |
| AS-03 | 准入非空、dense 完整、词法成功执行且零命中时，可按预声明的规则用实际 dense 名次融合，保留词法已执行的证据。资格和覆盖已证实且准入全集为空时，两支结果为空并零重排；该结果仅证明此轮为空。 | V1-C03/C27；§13.4 |
| AS-04 | 双支数据不齐、资格或版本无法确定、非空全集的 dense 为空/未运行/缺兼容向量、词典缺失、数据库或供应商报错时，返回可区分的非成功结果。不得将失败支记为无命中而继续输出。 | V1-C03/C27；§4.2/§13.4/§36 |
| AS-05 | 候选身份、名次或来源被丢失、伪造、冲突或跨请求重放，或重排回包对提交集合缺项/多项时，拒绝该轮结果。权限或版本等实质漂移使结果失效时，禁止该轮后续新逻辑调用并丢弃在途回包。若授权只覆盖一次物理发送或要求逐次复核，而公开端口无法保证，则在发起前返回 `BLOCKED`。 | V1-C20–C22、C25、C27/C28、V1-X01；§9/§13.4 |
| AS-06 | 按预先冻结的语料、词典、查询、技术预期和证据条件，实际执行两支、融合和重排；证据可证明同一隔离 PG18 环境同时具备 pgvector 和 pg_jieba，实际调用和计算同属一次尝试。环境或真实调用缺失时，保留其实际未验证状态。 | V1-C27、V1-X11；§4.2/§13.2/§32 |

## Edge, Failure, and Unknown States

- 空全集须由当前授权范围、资格及覆盖证据正向确认。准入非空时，仅在词法已执行并证实零命中、dense 完整时适用单支空规则；缺失、失败、未执行、版本不明、密集路径覆盖不足均单独报告。先区分当前权限已拒绝、所需前提未知、输入冲突或执行实际失败，再决定是否继续。受保护身份不被枚举。
- 截断属于预先声明的正常排名窗口。窗口以外的合法项可由另一支命中；窗口内缺项、越界、重复、名次与身份不一致或无法认证同一轮来源的数据应失败关闭。外部逻辑调用一经发起，不假定能撤回已发送请求或取消其在途内部重试。发现实质漂移后，须丢弃过期回包并阻止该轮后续新逻辑调用。
- 025 的所有技术验收仅使用明确获准的非个人样本。调用方在每次新发起的 020 或 023 逻辑操作前核验当前权限、用途及本次实际送入端口的非个人 query、document chunk 或 rerank payload。样本许可须覆盖受控请求的整个处理期间，包括适配器规定的有限同内容重试。若许可只覆盖一次物理发送，或要求每次物理发送前复核，而公开端口无法保证，直接返回 `BLOCKED`，不得发起调用。重试由上游适配器独立控制。025 不跨请求重放，也不自主 fallback。留存最小证据，优先使用出处、摘要、规范化调用 ID 和结果字段；原文和内部身份仅在独立复算确有需要且获明确许可时纳入受控证据，凭证永不纳入。正式专业内容、家庭或未成年人数据、Gold 标签各自受现有权威约束。 [外部数据约束](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E6%8A%80%E6%9C%AF%E8%AE%BE%E8%AE%A1.md#L4431-L4453) · [024 Plan 的外发边界](https://github.com/pyxm1618/xiaoshuyin/blob/b3a056c19b8da28f04a4c6d726d4e433ed871929/specs/024-dense-only-retrieval-foundation/plan.md#L28) · [023 公共端口](https://github.com/pyxm1618/xiaoshuyin/blob/b3a056c19b8da28f04a4c6d726d4e433ed871929/apps/server/api/src/ai/reranker/rerank.ts#L15-L25) · [023 尝试上限](https://github.com/pyxm1618/xiaoshuyin/blob/b3a056c19b8da28f04a4c6d726d4e433ed871929/apps/server/api/src/ai/reranker/config.ts#L10-L12) · [023 同内容 POST](https://github.com/pyxm1618/xiaoshuyin/blob/b3a056c19b8da28f04a4c6d726d4e433ed871929/apps/server/api/src/ai/reranker/transport.ts#L264-L290) · [023 重试判定](https://github.com/pyxm1618/xiaoshuyin/blob/b3a056c19b8da28f04a4c6d726d4e433ed871929/apps/server/api/src/ai/reranker/transport.ts#L348-L357)

## Requirements

- **FR-001** [UPSTREAM: V1-C20, V1-C21, V1-C25, V1-C37, V1-X01; V1技术设计 §9, §9.1, §13.4] 两支基于同一轮的同一已验证准入全集、同一 Query、同一稳定 chunk 与精确版本身份。复用 017/016、024 和现有授权/RLS、Consent、Compliance、Safety。每支均在评分、排名及截断前执行资格约束。
- **FR-002** [UPSTREAM: V1技术设计 §4.2, §13.2, §13.4] Dense 和 lexical 各产出有界的重排前有序候选列表。词法从完整准入全集召回；在准入非空且 024 的向量完备与正窗口前提成立时，dense 必须有候选。词法的查询执行、词典版本/许可和所需配置必须可验证。
- **FR-003** [UPSTREAM: V1-C28; V1技术设计 §13.2, §13.4] RRF 只用两支实际名次，跨支相同且一致的 ID 合一。缺席的一支无名次贡献。结果须能从两支名单与冻结参数独立复算；融合完成后仅提交一次逻辑重排给 023 公共端口，适配器既有重试契约保持有效。
- **FR-004** [UPSTREAM: V1-C03, V1-C27, V1-C28; V1技术设计 §13.4, §36] 双空及词法单支空须满足 AS-03。覆盖、身份、版本、配置或当前资格未知时阻断；实际执行出错报告失败；伪造/丢失/重放、非法名次、同 ID 不同源或重排身份集合不相符时拒绝整轮结果，无部分成功或路由 fallback。
- **FR-005** [UPSTREAM: V1-C20–C22, V1-C25, V1-C39, V1-C41, V1-X01; V1技术设计 §9, §13.4, §32.13] 绑定当前权限、内容版本、语料、词典、配置及尝试身份。读取排名、每次新发起 020/023 逻辑操作及交付结果前，分别核验当前有效的同轮证据。逻辑操作须复核当前权限、用途、精确载荷和有限同内容重试许可；若公开端口达不到许可条件，返回 `BLOCKED`。实质漂移后禁止该轮后续新调用并丢弃过期结果。输出仅含有界候选、来源/版本和最少的核验字段。
- **FR-006** [UPSTREAM: V1-C27, V1-X11; V1技术设计 §4.2, §13.2, §32, §40] Stage A 通过须使用一次可追溯的实库与真实供应商实验，在同一隔离 PG18 环境中验证扩展共存、词典加载和实际两支查询，使用 020 的文档及查询向量和 023 重排的同轮真实调用。独立复算输入、双路排名、RRF 和最终截取，核验真实 023 回包的 ID、顺序、分数及一一对应关系。离线、数据库、embedding、reranker 与集成证据分别记录；无法核实的成本保持 `UNKNOWN`。
- **FR-007** [UPSTREAM: V1-C24, V1-C34, V1-C37, V1-X01, V1-X14; 总体技术架构 §11.1, §19A.2; AGENTS.md §§3–7] 保持 018 正式评测、生产词典、专业审批与技术链的边界。后续实现须有已准入计划、实际合入并经独立审核的最小依赖、明确开发授权，并依现有归属规则确定生产路径。

## Key Entities

- **准入快照**：当前已授权请求、精确版本/内容来源、完整准入集合、稳定 chunk 身份及当前资格证据。依赖既有权威解析。
- **候选排名记录**：尝试、支路、稳定 chunk ID、来源/版本、窗口和名次。重排结果与该轮提交的候选集合一一对应。
- **技术证据**：受控配置与语料/词典来源、PG/扩展环境、规范化调用标识及计算过程。不引入新业务实体。

## Success Criteria

- **SC-001**：在受控样本中，实际两支的资格、输入、窗口、候选和名次可逐项核对，独立计算得到相同 RRF 候选顺序，并从已核验的 023 回包得到相同最终截取。每个结果可追溯到精确的来源和版本。（AS-01、AS-02）
- **SC-002**：空结果、错误、漂移和证据不一致须有独立测试。跨支重叠的同一完整身份正常合一。预筛使已知不合格候选无法影响有效排名或占用窗口。单支或回包非法重复、伪造、冲突、越权或失效结果须被拒绝，不得释放失效结果或发起未授权的新逻辑调用。（AS-03–AS-05）
- **SC-003**：正向 Stage A 技术结论可回溯到同一环境及一次连贯的实际数据库和供应商调用；缺证据时标明对应未验证项，正式 Gold/生产状态另记。（AS-06）

## Acceptance Evidence

| Acceptance item | Verification type | Required evidence |
|---|---|---|
| AS-01 · FR-001/002 · SC-001 | Vitest + PG18 integration | 预声明完整准入集合、错场景/阶段/年龄/版本/权限等负例、跨窗 lexical-only 命中。逐支证实准入约束先于打分和截断，拒绝项未影响距离/词法名次。 |
| AS-02 · FR-003/005 · SC-001 | Vitest + 独立复算，真实回包随 AS-06 验证 | 独立复算输入和 chunk/版本身份、两支有界排名、重叠/单支项、平局、RRF 及最终截取。核验一次真实 023 逻辑调用和归一化响应的 ID、顺序、分数与对应关系；保留必要来源/版本。 |
| AS-03–AS-05 · FR-004/005 · SC-002 | Vitest + DB integration | 词法确认零命中、确认空全集、缺配置/向量、失败与未知独立；注入丢项/伪造/重放/冲突、RLS、撤回及并发版本变更。逐项验证 query、document chunk 和 rerank payload 的许可，分别计数逻辑调用与适配器内部网络尝试。许可覆盖有限同内容重试时，验证一次逻辑调用内重试保持同一载荷且不超上游范围；若只准一次或要求逐次复核而端口无法保证，验证 `BLOCKED` 且逻辑调用和物理发送均为零。在途发生撤回或漂移时，验证该轮后续新逻辑调用和失效结果释放均为零，已有内部重试独立记账。 |
| AS-06 · FR-006/007 · SC-003 | PG18 实库 + 受控真实调用 + 后续独立审阅 | 固定 subject、语料/词典来源与许可、fixture/配置摘要、PG18 与两扩展版本/加载及清理证明、020/023 调用和同轮排名溯源。独立复算技术步骤，核验 023 的真实归一化结果。留存必要的脱敏证据。分别记录 `PASS`、`FAIL`、`BLOCKED`、`NOT_VERIFIED` 或 `NOT_EVALUATED` 及原因；离线 stub 或历史证据不能替代本轮实证。 |

## Assumptions and Open Questions

### Remote dependency snapshot

| 依赖 | 基线证据与影响 |
|---|---|
| 024 dense/资格 | 规划和有限归属已合入 [#170](https://github.com/pyxm1618/xiaoshuyin/pull/170)、[#171](https://github.com/pyxm1618/xiaoshuyin/pull/171)；[main 上 T2401–T2409](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/specs/024-dense-only-retrieval-foundation/tasks.md#L3-L69) 全未勾选，未见已合入实现或可核实的预排名接口。规划修订 [#183](https://github.com/pyxm1618/xiaoshuyin/pull/183) 和 scratch CI 前置 [#182](https://github.com/pyxm1618/xiaoshuyin/pull/182) 仍 OPEN。#183 当前 head 为 [`c9477f8…`](https://github.com/pyxm1618/xiaoshuyin/commit/c9477f85a653d68aca18798009f150186b6bfe40)，只改 Plan/Tasks，含 T2403 精确 Scene-bound 版本查找范围。当前 024 Plan 的密集排名和最终重排结果是规划信息，未来以实际合入接口和证据为准。 |
| 019/022 词法 | 019 的 [PG18 + pgvector 基础](https://github.com/pyxm1618/xiaoshuyin/pull/110) 与 022 的 [#149](https://github.com/pyxm1618/xiaoshuyin/pull/149) 分属不同试验证据。#149 已合入，正文记录两次隔离 Stage A 词法 PASS（试验 subject [`aa57d7f…`](https://github.com/pyxm1618/xiaoshuyin/commit/aa57d7f01952a4481d597937519ee9aa4fee56a2)），未在可见 PR 证明中确认最终独立 Audit 2；正文仍为 Pending。须按所需范围核实审计与环境。022 的[测试词典和词法试验](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/specs/022-pg-jieba-lexical-readiness-spike/spec.md#L65-L91)仅用于测试；常规 019 镜像是否具备词法扩展、同库共存及目标部署阶段能力均需各自实证。 |
| 020/023 供应商 | 020 原生 `text_index` 修复 [#175](https://github.com/pyxm1618/xiaoshuyin/pull/175) 仍 OPEN，正文明确未调用真实 DashScope。确认合入的 020 公共契约满足受控定位与身份要求后才使用；以兼容性和真实验证为门槛。023 [#172](https://github.com/pyxm1618/xiaoshuyin/pull/172) 已合入，正文记录独立 Audit 2 PASS，证据范围为适配器；B 的实际调用另验。 |
| 021/018 专有边界 | [#168](https://github.com/pyxm1618/xiaoshuyin/pull/168) 仍 OPEN，Candidate A 的真实 sparse payload 验证因凭证受阻，A 与 B 的独立词法技术验证无依赖关系。[018 T1801](https://github.com/pyxm1618/xiaoshuyin/blob/575495386d52f58a690155f103107ae0afa9bd6d/specs/018-professional-retrieval-gold-dataset/tasks.md#L13-L86) 记录语料及评审者前置受阻。当前 [Digital Use v1 知识绑定](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/packages/scenes/digital-use/professional-knowledge-binding.ts#L14-L20)仍为空。 |

### Clarify

B 把 022 已报告可行的词法机制与可复用的 dense 和 023 重排连接，补足可比较的候选链。Registry 的生产选路留给正式对照证据与批准版本，Context Builder 在自己的边界消费后续获准上下文。 [生产 RAG 条件](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E6%8A%80%E6%9C%AF%E8%AE%BE%E8%AE%A1.md#L4992-L5004) · [Context Builder](https://github.com/pyxm1618/xiaoshuyin/blob/cb77a57b5cba035db5706621d10f1ab8da88d766/Docs/V1%E6%8A%80%E6%9C%AF%E8%AE%BE%E8%AE%A1.md#L2649-L2678)

| 并行工作（修订时观察） | 实际交会与处理 |
|---|---|
| 前端 [main `c707f95…`](https://github.com/pyxm1618/xiaoshuyin-frontend/commit/c707f952ed8d4a5bfcec562d414c23145ec66bdd) | [FE #26](https://github.com/pyxm1618/xiaoshuyin-frontend/pull/26) OPEN，涉及工程治理和真机/视觉验收；[FE #27](https://github.com/pyxm1618/xiaoshuyin-frontend/pull/27) 已合入契约同步治理；[FE #28](https://github.com/pyxm1618/xiaoshuyin-frontend/pull/28) 已合入 entry/consent OpenAPI 和生成类型同步。025 为后端内部技术链，无共享 API/typegen 变更或合并依赖。 |
| 后端 [#159](https://github.com/pyxm1618/xiaoshuyin/pull/159)、[#161](https://github.com/pyxm1618/xiaoshuyin/pull/161) | OPEN。分别涉及孩子参与与 INSUFFICIENT、情绪调节 1 的 Authority 修订。规划冻结前重读已合入 Authority，若阶段、适用性、Consent 或 Scene 契约发生实质变化，暂停受影响工作并重新收敛。 |
| 后端 [#179](https://github.com/pyxm1618/xiaoshuyin/pull/179) | OPEN。改动 Intervention eligibility 与 Scene runtime；在验证共同准入接缝和开启集成前核对有效契约与归属，存在冲突便暂停对应集成。 |
| 后端 [#162](https://github.com/pyxm1618/xiaoshuyin/pull/162)、[#184](https://github.com/pyxm1618/xiaoshuyin/pull/184) | OPEN。触及迁移链及公共迁移验证，包括 upgrade/atomicity。验证真实环境或计划变更共享文件前应核对迁移与夹具，发现重叠时先协调归属和可复现环境。 |
| 024 [#182](https://github.com/pyxm1618/xiaoshuyin/pull/182)、[#183](https://github.com/pyxm1618/xiaoshuyin/pull/183) | OPEN。分别涉及 scratch CI 的 pgvector 初始化和 024 迁移验证、精确 Scene-bound 查找规划。任何依赖这些能力的实库/集成验证须看真正合入物及可复现证据。024 的基线仍为只准入规划与有限归属。 |

1. **可并行规划**：本 Spec 与 Plan AI 2 中不依赖上游实现的部分可并行。上述交会点按实际影响暂停，其他规格和规划可以继续。可以设计双支及空列表证据、权限测试和受控语料来源，实际接口和路径须等远端实物。
2. **独立测试启动**：先完成 025 自己的 Plan／Checklist／Tasks、Analyze、独立 Audit 1 exact-head 审阅，以及规划准入和适用路径的所有权准入并取得开发授权。此后仅当范围、数据和路径能独立证明且不争用 024 共享路径时，可考虑纯 RRF 或词法机制测试并行。当前任何代码或测试改动均未获授权。
3. **集成和总体验收**：依赖 024 的开发须确认实际已审计合入的最小接缝。精确版本/chunk 身份、已授权全集与重排前 dense 排名须能在同一个可验证的已合入兼容版本快照上组合，并绑定同一轮证据。该快照可包含多个已合入且受审的改动，025 的路径与使用授权按独立治理核实。024 与该接缝无关的任务可继续进行。若接缝缺失、只能调用 C 最终 Top Context、需另造准入规则或无法取得同一快照，暂停对应工作。
4. **技术方案留给 Plan AI 2**：在实物契约允许的范围内预先冻结词法查询和可复算排序、两支窗口、RRF 常数、排序/平局规则、融合与输出上限、词法空时的可比试验证据、同轮绑定与独立验证方法。参数仅用于技术候选验证，不推导既有 024 参数、生产权重、相关性或临床阈值。
5. **停止条件**：发现真实 Authority 歧义、遗漏的生产归属、前置能力缺失、权限/版本/证据不可验证、冲突改动或需跨越冻结范围时，记录具体状态和阻塞环节。需要改变产品或架构权威时先由 Owner 解决；不以改 Docs、registry、现有切片或绕过扩展管理来推进本规格。

### Freeze and Handoff

已冻结 Candidate B 范围与可观察行为。实际接缝、共存环境和权限是前置证据。Plan AI 2 使用本规格的 exact head、Git blob 和最新远端差异。本阶段交付 `spec.md`。独立审阅结论在文件外绑定此次提交的 exact head 和 spec blob，状态更新不改写本规格。写入时本切片技术验证尚未执行，开发未获授权。
