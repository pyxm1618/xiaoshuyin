# Tasks: Slice 26 — Candidate A 密集与稀疏混合检索基础

**输入**：[Spec](./spec.md) blob `5fc1579fa2ead61602ee2608e463191cb6724b94`、[Plan](./plan.md)、[Checklist](./checklist.md)。
**状态**：任务完成状态待真实证据和 closeout。T2604 已定位前置实物，集成方案与命令见 Plan B–D，写入仍待相应准入。许可组按 RED → 最小实现 → GREEN → 检查实际 diff 的顺序运行。记录 exact head、测试命令与实际输出。

## 独立机制组

- [ ] T2601 [REQ:V1-X14; FR-001, FR-005, FR-006] 执行组准入与基线核对（只读） [VERIFY:.specify/scripts/validate-change-governance.mjs]
  - V06。核实当前 main 的 CI/治理、冻结规格/计划、独立 exact-head Audit 1、该组实际允许的写路径及开发授权。核对并行改动是否争用实际路径。开始写入后以已验证 main 跑 change governance 并检查实际 diff。缺哪项就暂停该组。
  - T2602/03 在自身准入后可各自推进，无需等待 024 实物、外部凭证、重排或正式 Gold。T2602 需要隔离真库，T2603 可纯离线。

- [ ] T2602 [REQ:V1-C27, V1-C28; V1技术设计 §4.2/§13.2; FR-002, FR-004] 交付配对准入行集的真库双路精确排名 [VERIFY:tests/db/dense-sparse-hybrid-representation.test.ts tests/evidence/dense-sparse-hybrid-representation.json]
  - 前置 T2601 对本组正向结果。V01。用非个人合成项覆盖边界坐标、映射与 Float32 往返、乱序重复、负值/越界/非安全索引、空或全零、维度、型别与候选索引限制区别、非零下溢及溢出。涵盖两路高分未准入项不得入窗、缺半表示和错配时整轮拒绝、两个 top-3 逐值独立复算及跨窗平局。先观察 RED，再按 Plan A 的镜像、既有 bootstrap 与普通 runtime 角色执行真实两类型排名。
  - 严格执行 Plan A 的 `S26_PAIRED_PG_VERIFY=1` 命令，以全部目标用例实际执行、零 skip、版本/角色/镜像摘要和现场清理结束。仅写本行两个 VERIFY 路径，零生产迁移、模块或持久化。以 021 为底层证据，本组的临时关系不代真实业务排名与 Stage A。

- [ ] T2603 [REQ:V1-C03, V1-C28; V1技术设计 §13.2/§13.4; FR-002, FR-003, FR-004] 实现无 I/O 的融合参考与独立 oracle [VERIFY:tests/ai/dense-sparse-hybrid-fusion.test.ts]
  - 前置 T2601 对本组正向结果。V02。以 Plan A 的最小纯函数输入和独立 oracle 覆盖两个例子（并集含 5 个及四项同分跨 cap）、两支排序、精确窗口数、重叠/单支入窗、跨查询/准入全集/表示/来源漂移、非法成员、非有限分数、重复。空全集只接纳双支成功且均空。
  - 仅写 Plan A 的测试和测试 helper。运行 `bunx vitest run tests/ai/dense-sparse-hybrid-fusion.test.ts`，零 skip。oracle 自行复算预期，测试调用待测函数比较，不通过该函数生成预期。真实业务消费者证实需要生产模块时，在 T2605 定向审阅后才考虑 Plan A 候选 EXACT 单文件。

## 接缝与集成组

- [ ] T2604 [REQ:V1-C20, V1-C21, V1-C22, V1-C25, V1-C37, V1-X01, V1-X14; FR-001, FR-002, FR-005] 复核共同准入和版本的最小实物接缝（只读） [VERIFY:tests/evidence/dense-sparse-hybrid-integration-admission.json]
  - V03。可与独立组并行只读核实。记录实际合入 commit、路径、公共契约、独立审阅和可组合性。逐项确认同一轮资格、版本/source-set、chunk 文本和身份、必要重新核验以及任何拟复用的密集表示兼容。只有 042 草案、规划、现成 dense-only fingerprint 或已重排 Top Context 时，不能给依赖集成准入。
  - 实物接缝与适用 021 已在 Plan B 定位。采用原 owner 回调与独立配对 A 表示，同事务无持久化参数关系。独立 Audit 1、三个 EXACT 的 ownership、实际组开发授权待完成。获准后证据文件随真实实现 PR 写入，记录通过的准确实物和适用范围。

- [ ] T2605 [REQ:V1-C03, V1-C20, V1-C21, V1-C22, V1-C24, V1-C25, V1-C27, V1-C28, V1-C37, V1-C39, V1-C41, V1-X01; FR-001, FR-002, FR-003, FR-004, FR-005] 连接同轮准入、双支真库和一次逻辑重排 [VERIFY:tests/integration/dense-sparse-hybrid-retrieval.test.ts]
  - 前置 T2601 对集成组、T2602/03、T2604 和其定向冻结。V03/V04。以真实 PG18 和已合入适用权威接口证明拒绝项在两支打分及截断前剔除，正常候选含指向精确版本与 source-set 的 chunk；用真实权限、RLS 和已登记角色验证拒绝/撤回/版本漂移。重排用确定性端口替身，核对提交 ID、有限分数、名次、截取；注入少项/多项/跨轮重放/同 ID 异源。
  - 验证预授权缺失及单次许可阻断时逻辑/物理调用均为零；有效有限重试保持载荷，漂移后零新逻辑请求且零陈旧发布。在途物理尝试单独记录。按 Plan C–D 比对所有已用许可、来源权利及最早期限，验证真实最后 COMMIT 后到发送、确认空或释放之间的失效。确证空、结果冲突、缺支路、DB/供应商失败可区分。按 Plan B–D 的真实 PostgreSQL 路径运行。Hosted canonical 全套默认执行该文件，本地用 `S26_INTEGRATION_PG_VERIFY=1`。核验实际文件和零 skip，覆盖现行角色可用的真实 vector/sparsevec。

- [ ] T2606 [REQ:V1-C27, V1-C41, V1-X14; V1技术设计 §4.2/§13/§32.13; FR-002, FR-003, FR-005, FR-006] 完成同轮 Stage A 真实技术验收 [VERIFY:tests/evidence/dense-sparse-hybrid-stage-a.json]
  - 前置 T2605、对应环境和明确许可。V05。冻结合成 corpus/query 及期望、真实配置/环境和编号，独立核对本次载荷和重试许可。执行 Plan D 的 `S26_STAGE_A_VERIFY=1`，核对同次 document/query 020、PG18 vector/sparsevec、真实 023、最终截取。守卫精确 wire bytes 及物理发送预算，固定三段逻辑调用、最多六次物理发送。两种真实公共端口均先装同一 wire 守卫，未证明守卫有效时实际发送为零。Vitest 用例 240 秒，采用更早批准的绝对截止和清理窗口，失败不重启链。
  - Stage A 证据按 Plan 记录可复算的身份/版本、独立参考和环境清理。缺许可、访问、数据、配置或实际可复算链时单列阻断或未验证。正向证据仅来自当次实际运行。正式 Gold/生产另行记录。

## 验证与收敛

- [ ] T2607 [REQ:V1-C27, V1-C28, V1-X01, V1-X14; FR-001, FR-002, FR-003, FR-004, FR-005, FR-006] 回读权威、验证候选并准备独立 Audit 2 与任务证据 [VERIFY:scripts/verify-all.mjs scripts/guard-static.mjs]
  - V06。候选按组复核精确 base/head、授权路径、计划绑定、静态守卫、自测、spec/change governance、CI 和实际输出。独立机制范围的验证只称其范围。完整 A 技术通过需要 T2602–T2606 的有效证据。
  - 保留独立 Audit 2 exact-head 和真实 CI/治理证据。按 Plan D 保留 T2602/03 在单一实际实现 PR delta。Owner 合入后，依现行 schema v4 分别预注册真实三来源，后续 closeout 绑定实际 head、允许的 DELTA/TREE、CI 及本任务 VERIFY 合同。所有被阻断的任务保持未完成。
