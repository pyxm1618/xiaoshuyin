# Tasks: Slice 25 — Candidate B 词法混合检索基础

**Input**: 冻结 Spec blob 4f8c8d3631403f4138d5d5e62e5b1e5fd24cac35、Plan、Checklist 与四 Authority
**Gate**: 所有任务保持未勾选，机制已有 #213 限定实测。只在当前组所需的独立确切提交审阅、规划、路径入册和 Developer 授权都成立时开工。各任务以指定负例 RED 起步、观察到预计失败后最小实现，重新运行 GREEN，并核查实际 diff。T2504 定向草案已列实际接口、实现路径和测试运行细节，待 Main 检查、独立 Audit 1、Owner 合入及归属准入。以下 [REQ] 与 [VERIFY] 是原始规划准入后的不可变历史任务合同，现列验证锚点不预授权集成写入。

## Phase A — 独立机制

- [ ] T2501 [REQ:V1-X14, V1-C28; FR-007] 核对独立机制执行准入、最新 main 及实际变更范围（只读） [VERIFY:.specify/scripts/validate-change-governance.mjs]
  - 核实冻结规格及三份规划字节、最新真实 main CI/治理、竞合 PR 的实际文件和本次执行组对应的新生产 EXACT 所有权，检查该组的写入路径未被占用。审查所需真实扩展与许可证据哪些适用于各自任务。未许可的路径或缺少准入时停止该任务，不扩大权威。
  - V08。执行 `node .specify/scripts/validate-change-governance.mjs --base <verified-main> --head HEAD` 检查真实范围与已合入规则。预开发先读真实权限，首次改动后复验实际 diff。把门闸输入和实际结果记入实现 PR 证据。最终以真实 GOVERNANCE source 的脚本 TREE 绑定并核实上游治理的同 head CI。

- [ ] T2502 [REQ:V1-C28; V1技术设计 §13.2/§13.4; FR-003, FR-004] 实现有界纯 RRF 及独立计算验证 [VERIFY:tests/ai/lexical-hybrid-rrf.test.ts]
  - 前置 T2501 及 Plan 精确路径授权。写入限于 rrf.ts 与该唯一测试。验证 V03。独立预声明重叠/单支、空白或冲突尝试标识、同支重复与名次缺口、ID/来源冲突、精确平局和 20 上限。尾部覆盖留 T2505。
  - 运行 `bunx vitest run tests/ai/lexical-hybrid-rrf.test.ts` 观察 RED 后实现，再跑并检查稳定 ID、两支名次与可复算贡献。确认不涉及业务授权、DB、扩展、模型、024 或其他可写路径。此任务不等待外部 key 或 024。

- [ ] T2503 [REQ:V1-C21, V1-C27, V1-X01; V1技术设计 §4.2/§13.2; FR-001, FR-002, FR-004, FR-006] 实现仅在调用者准入全集内排序的 PG 机制并验证真库 [VERIFY:tests/db/lexical-hybrid-lexical-rank.test.ts]
  - 前置 T2501 及 Plan 精确路径授权。只写 lexical-rank.ts 与该唯一测试。隔离库构建用 022 fixture 与批准 vector bootstrap，只读现有脚本。固定并许可新证据所需语料、字典、构建和运行身份。验证 V01/V02。SQL oracle 和手工预声明核验词法字典差异、分数、平局及窗口。分别观察合法零命中、错误字典、DB 失败和高匹配未准入项。核验 setup/migrator/runtime 真实角色权限。
  - 先执行默认命令，核实轻量测试和真库条目的明确 skip。另用 Plan Design 1 的完整 opt-in 命令执行真实套件，核实同一 DB 的两扩展、向量距离、实际字典和排序。核实每个精确容器/volume 的清理。实际环境不可用记 BLOCKED 或 NOT_VERIFIED，正向命令不以 skip PASS。该机制不等待 024 或 provider key。数组机制不构成业务表 FORCE RLS 或 AS-01/06 端到端实证。

## Phase B — 集成门与实现

- [ ] T2504 [REQ:V1-C20, V1-C21, V1-C25, V1-C37, V1-X01, V1-X14; FR-001, FR-005, FR-007] 核验真实 024 同轮接缝，触发集成规划定向冻结（只读闸门） [VERIFY:tests/evidence/lexical-hybrid-integration-admission.json]
  - T2504 只读评估可与机制推进同时进行。逐项执行 Plan §Design 3 验证，证据须来自可组合、已经合入与受审查的版本。已核对 #287 合入及本地两条实测记录。正式准入待实际 Main 验证、独立 Audit 1 与 Owner 决策。缺资格/覆盖/精确版本与原文/重排前 dense、无法同轮验证或需要越权调用时停止 T2505/06，并记录具体上游缺口。
  - 验证 V04。通过只读核对后按既有流程定向补订三份规划正文，锁定集成路径/接口、测试实际步骤和授权方式，保持历史 [REQ]/[VERIFY] 字节一致，完成 Analyze 与独立 exact-head 审阅。新增归属另行预授权。获准实现阶段将经核实的实际 head、审阅、契约、快照和权限决定保存至本任务的 admission JSON，随真实实现 PR 提交。

- [ ] T2505 [REQ:V1-C03, V1-C20, V1-C21, V1-C22, V1-C24, V1-C25, V1-C27, V1-C28, V1-X01; FR-001, FR-002, FR-003, FR-004, FR-005] 连接合法共用快照、两支排名和一次逻辑 023，证明失败及并发边界 [VERIFY:tests/integration/lexical-hybrid-retrieval.test.ts]
  - 前置 T2502/T2503/T2504、集成版规划/归属准入及 Developer 授权。验证 V01/V03/V04/V05/V06。绑定同轮快照并在本行固定 Vitest 验证入口执行实际 DB 场景。只在定向规划和独立 EXACT index.ts 归属准入后接入 `retrieveCandidateBContext`，lexical-rank.ts 只调整窄查询类型。先跑默认缺扩展真实负例，再用 Plan 的 C17 setup 与 S25 严格命令证明当前真库正向。验证 protected 表的真实 FORCE RLS 和拒绝资格，证明存在高匹配未准入候选仍不会占窗，且 lexical-only 可在 dense 窗外。验证两支独立窗口覆盖及缺尾部候选、实质漂移、词法零命中、已证空全集、伪造/冲突/重放与回包缺项/多项。
  - 在初次权限、post-COMMIT、020 回包后、023 前及 023 后释放复核分别注入负例。精确区分逻辑调用与内部网络发送。禁止未获许可的新请求和过期释放。仅在隔离测试实例内注入测试 authority 和 fixture，真实 credential 缺席不阻挡合规的 deterministic 和 DB 机制验证。

- [ ] T2506 [REQ:V1-C27, V1-C41, V1-X11, V1-X14; FR-003, FR-005, FR-006, FR-007] 运行同轮真实 Stage A 并保留可复算证据 [VERIFY:tests/evidence/lexical-hybrid-stage-a.json]
  - 前置 T2505、本轮批准的非个人样本（覆盖精确目的、外发和适配器内部同内容有限重试）、真实 020/023 实际访问及同库环境。验证 V07。使用 Plan 的固定 Stage A 测试名和另获 Owner 批准的本地 manifest，只运行一次。复用 024 admin 文档入口及独立的精确 B 文档许可，核对当前资格和原 ProcessingRequest。先跑两个公开默认端口的离线出站 canary，再检查外部授权、原子消费一次性 claim、阶段与期限；运行真实调用时两端口共用测试专用实际 fetch 守卫。只有正向运行实际发生才在本行约定的证据路径写入正向 Stage A 证据。
  - 证据包括 exact subject 配置、许可和语料/字典摘要、实际 PG/扩展与两支计算、020 document/query 调用、023 标准化 ID/score/rank，独立复算和资源清理。本轮缺先决条件时不发请求。结果先记在 repo 外，经外层清理、准确 subject/输入、证据 hash 与分类独立核验后才能 evidence-only 追加。失败或部分执行不得重开 claim，无 positive evidence 保持未完成。

## Phase C — Regression and Convergence

- [ ] T2507 [REQ:V1-X14, V1-C27, V1-C28, V1-X01; FR-001, FR-002, FR-003, FR-004, FR-005, FR-006, FR-007] 回读 Authority、运行全量守卫与收敛，准备独立 Audit 2 与任务证据 [VERIFY:scripts/verify-all.mjs scripts/guard-static.mjs]
  - 每个拟交付范围分别以最终候选实际变更核对已准入计划和 ownership。验证 V08。执行 scope、生产守卫、Spec/Change Governance 和自测，核查工作流的 `node scripts/verify-all.mjs`、实际上传产物和六项准确 required checks。维持性核验用本行脚本的真实 TREE blob，不运行写共享归档的本地选项。计划内完整 B 技术终态要求 T2502–T2506 的真实证据。机制可先在同一未合入实现 PR 中申明限定结果。所有任务继续未勾选，完整回归证据等实际集成。
  - 按 Plan Task evidence and closeout 逐项绑定真实 PR/head、允许 TREE / DELTA 和现场证据。实际实现 PR 全部合入后先独立准入真实 postMergeCloseouts 条目，再用 schemaVersion 4 证据 PR 勾选获准且实证的任务。合并由 Owner 决定。

## Dependencies & Execution Order

- T2501 后 T2502 与 T2503 允许独立推进，两组在同一未合入 025 实现 PR 中协调唯一 feature binding。不争用 024/017/CI 或迁移。
- T2504 只读核查实际合入供应链，并等 Main 官方证据。集成待定向规划审阅、Owner 合入、精确归属和 Developer 授权。T2505 → T2506。T2507 可先验证实际提交的独立机制范围，完整条目等整个合同证据。
- 若同一 scope 内未消除对 Authority、路径或新外发处理授权的冲突，将该项保持 BLOCKED。Formal Gold、正式语料与生产启用留待其 owner。
