# Tasks: Slice 25 — Candidate B 词法混合检索基础

**Input**: 冻结 Spec blob 4f8c8d3631403f4138d5d5e62e5b1e5fd24cac35、Plan、Checklist 与四 Authority
**Gate**: 所有任务未执行。只在当前组所需的独立确切提交审阅、规划、路径入册和 Developer 授权都成立时开工。各任务以指定负例 RED 起步、观察到预计失败后最小实现，重新运行 GREEN，并核查实际 diff。除 T2502/T2503 机制任务外，计划中的集成实现与测试写路径由 T2504 指定的重新冻结流程确定。

## Phase A — 独立机制

- [ ] T2501 [REQ:V1-X14, V1-C28; FR-007] 核对独立机制执行准入、最新 main 及实际变更范围（只读） [VERIFY:V08; Audit 1 exact-head, actual planning/ownership merge PRs, current remote main and branch diff]
  - 核实冻结规格及三份规划字节、最新真实 main CI/治理、竞合 PR 的实际文件和本次执行组对应的新生产 EXACT 所有权，检查该组的写入路径未被占用。审查所需真实扩展与许可证据哪些适用于各自任务。未许可的路径或缺少准入时停止该任务，不扩大权威。
  - 与机制实现 PR 关联时，按现行治理记录此只读门证据并绑定实际候选及随 PR 提交的可核验验证资料。后续规划或通用 CI 不可替代实际执行证据。

- [ ] T2502 [REQ:V1-C28; V1技术设计 §13.2/§13.4; FR-003, FR-004] 实现有界纯 RRF 及独立计算验证 [VERIFY:V03; bunx vitest run tests/ai/lexical-hybrid-rrf.test.ts]
  - 前置 T2501 及 Plan 精确路径授权。写入限于 rrf.ts 与该唯一测试。测试矩阵在 Plan §Design 2。独立算法期望必须预声明，包含重叠/单支、非法序列、ID/来源冲突、精确平局和 20 上限。
  - 实现后重跑该测试，检查返回序列含稳定 ID 和可复算贡献。确认不涉及业务授权、DB、扩展、模型、024 或其他可写路径。此任务不等待外部 key 或 024。

- [ ] T2503 [REQ:V1-C21, V1-C27, V1-X01; V1技术设计 §4.2/§13.2; FR-001, FR-002, FR-004, FR-006] 实现仅在调用者准入全集内排序的 PG 机制并验证真库 [VERIFY:V01,V02; bunx vitest run tests/db/lexical-hybrid-lexical-rank.test.ts]
  - 前置 T2501 及 Plan 精确路径授权。只写 lexical-rank.ts 与该唯一测试。隔离库构建用 022 fixture 与批准 vector bootstrap，只读现有脚本。固定并许可新证据所需语料、字典、构建和运行身份。以 SQL Oracle、手验预声明顺序和 runtime 角色权限验证排名。对缺字典、合法零命中和高匹配未准入等分别观察真实结果。
  - 对同一 DB 观察实际 pgvector/pg_jieba 扩展、向量探针、词典已用及真排序。容器/volume 清理须记录。环境不可用时保留 BLOCKED 或 NOT_VERIFIED，不以模拟替代。此机制不等待 024 或 provider key。机制台账不当作已完成 AS-01、AS-06 端到端验收。

## Phase B — 集成门与实现

- [ ] T2504 [REQ:V1-C20, V1-C21, V1-C25, V1-C37, V1-X01, V1-X14; FR-001, FR-005, FR-007] 核验真实 024 同轮接缝，触发集成规划定向冻结（只读闸门） [VERIFY:V04; merged implementation head, independent exact-head audit, path/contract and snapshot verification]
  - T2504 只读评估可与机制推进同时进行。逐项执行 Plan §Design 3 验证，证据须来自可组合、已经合入与受审查的版本。当前状态 BLOCKED。缺资格/覆盖/精确版本与原文/重排前 dense、无法同轮验证或需要越权调用时停止 T2505/06，并记录具体上游缺口。
  - 通过只读核对后，由规划工作按既有流程更新三份规划、精确锁定集成路径/接口、测试入口和授权方式、完成 Analyze 和独立 exact-head 审阅。适用归属另行预授权。T2504 不授予代码权限。

- [ ] T2505 [REQ:V1-C03, V1-C20, V1-C21, V1-C22, V1-C24, V1-C25, V1-C27, V1-C28, V1-X01; FR-001, FR-002, FR-003, FR-004, FR-005] 连接合法共用快照、两支排名和一次逻辑 023，证明失败及并发边界 [VERIFY:V01,V03,V04,V05,V06; fresh cross-artifact audit and Vitest + real PG18 evidence from frozen integration entry]
  - 前置 T2502/T2503/T2504、集成版规划/归属准入及 Developer 授权。按计划的 scope 绑定同轮快照并建立全部负例，实际接口和测试路径只依据定向审阅后的规划。验证 lexical-only 命中在 dense 窗外、恶意候选和逐步漂移、词法零命中、已证空全集、伪造/冲突/重放与回包缺项/多项。
  - 精确区分逻辑调用与内部网络发送。禁止未获许可的新请求和过期释放。仅在隔离测试实例内注入测试 authority 和 fixture，真实 credential 缺席不阻挡合规的 deterministic 和 DB 机制验证。

- [ ] T2506 [REQ:V1-C27, V1-C41, V1-X11, V1-X14; FR-003, FR-005, FR-006, FR-007] 运行同轮真实 Stage A 并保留可复算证据 [VERIFY:V07; exact candidate, PG18/dual extension and dictionary, owned provider-run evidence and independent recomputation]
  - 前置 T2505、本轮批准的非个人样本（覆盖精确目的、外发和适配器内部同内容有限重试）、真实 020/023 实际访问及同库环境。使用 T2504 后冻结的明确 Stage A 命令，全部出站使用公开接口。
  - 证据包括 exact subject 配置、许可和语料/字典摘要、实际 PG/扩展与两支计算、020 document/query 调用、023 标准化 ID/score/rank，独立复算和资源清理。本轮依赖不可用记录对应状态并停止相应真实操作。无 positive evidence 时保持该任务未完成。

## Phase C — Regression and Convergence

- [ ] T2507 [REQ:V1-X14, V1-C27, V1-C28, V1-X01; FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007] 回读 Authority、运行全量守卫与收敛，准备独立 Audit 2 与任务证据 [VERIFY:V08; exact scope, required CI checks, canonical verify-all archive, and task evidence]
  - 每个拟交付范围分别以最终候选实际变更核对已准入计划和 ownership。执行 Scope、生产守卫、Spec/Change Governance 及自测和 `bun run verify-all -- --archive`，回读实际输出与六项准确 required checks。计划内完整 B 技术终态要求 T2502–T2506 的真实证据。独立机制交付只申明其限定结果和所验证的任务，保留未完成的完整回归项。
  - 所有 [VERIFY] 对应实际 PR、head、changed files 和具体证据。已完成任务的关闭凭证按仓库要求绑定实际合入实现 PR，不以规划候选、无关 CI、失效 head 或仅外部说明替代。合并由 Owner 决定。

## Dependencies & Execution Order

- T2501 后 T2502 与 T2503 允许独立推进，两组只有同一机制 PR 在最后收集 change-binding 的协调。不争用 024/017/CI 或迁移。
- T2504 只读核查可以先做，当前集成 Group 保持 BLOCKED。T2505 → T2506。T2507 可先验证实际提交的独立机制范围，完整条目等整个合同证据。
- 若同一 scope 内未消除对 Authority、路径或新外发处理授权的冲突，将该项保持 BLOCKED。Formal Gold、正式语料与生产启用留待其 owner。
