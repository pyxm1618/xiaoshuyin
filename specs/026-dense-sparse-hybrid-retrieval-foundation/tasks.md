# Tasks: Slice 26 — Candidate A 密集与稀疏混合检索基础

**输入**：[Spec](./spec.md) blob `5fc1579fa2ead61602ee2608e463191cb6724b94`、[Plan](./plan.md)、[Checklist](./checklist.md)。
**状态**：所有任务未执行。带新测试或证据路径的验证入口待对应组冻结，本草案不授予写入。许可组按 RED → 最小实现 → GREEN → 检查实际 diff 的顺序运行。记录 exact head、测试命令与实际输出。

## 独立机制组

- [ ] T2601 [REQ:V1-X14; FR-001, FR-005, FR-006] 执行组准入与基线核对（只读） [VERIFY:.specify/scripts/validate-change-governance.mjs]
  - V06。核实当前 main 的 CI/治理、冻结规格/计划、独立 exact-head Audit 1、该组实际允许的写路径及开发授权。核对并行改动是否争用实际路径。开始写入后以已验证 main 跑 change governance 并检查实际 diff。缺哪项就暂停该组。
  - T2602/03 在自身准入后可各自推进，无需等待 024 实物、外部凭证、重排或正式 Gold。T2602 需要隔离真库，T2603 可纯离线。

- [ ] T2602 [REQ:V1-C27, V1-C28; V1技术设计 §4.2/§13.2; FR-002, FR-004] 在隔离真库验证双表示边界 [VERIFY:tests/db/dense-sparse-hybrid-representation.test.ts]
  - 前置 T2601 对本组正向结果。V01。用非个人合成项覆盖边界坐标、映射与 Float32 往返、乱序重复、负值/越界/非安全索引、空或全零、维度、型别与候选索引限制区别、非零下溢及溢出。先观察 RED，再跑真实 PG18 两类型与独立精确距离 oracle。确认普通 runtime 角色和临时资源清理。扩展缺失或真库跳过时不得报告真库成功。
  - 候选验证入口 `bunx vitest run tests/db/dense-sparse-hybrid-representation.test.ts`。冻结时绑定本组数据库启动与真实执行证据，所有数据库状态局限于隔离环境。

- [ ] T2603 [REQ:V1-C03, V1-C28; V1技术设计 §13.2/§13.4; FR-002, FR-003, FR-004] 实现无 I/O 的融合参考与独立 oracle [VERIFY:tests/ai/dense-sparse-hybrid-fusion.test.ts]
  - 前置 T2601 对本组正向结果。V02。用 Plan 手算与小夹具覆盖两支排序和窗口、重叠/单支入窗、常数项和稳定平局，分别测试双支确证为空、缺失/冲突、非有限分数和重复。断言入重排集合唯一和上限，缺支与所谓零命中不可伪装成功。
  - 候选验证入口 `bunx vitest run tests/ai/dense-sparse-hybrid-fusion.test.ts`。可重复的独立 oracle 不调用待测融合函数，无 DB/021 复跑、020/023 或 024 依赖。

## 接缝与集成组

- [ ] T2604 [REQ:V1-C20, V1-C21, V1-C22, V1-C25, V1-C37, V1-X01, V1-X14; FR-001, FR-002, FR-005] 复核共同准入和版本的最小实物接缝（只读） [VERIFY:tests/evidence/dense-sparse-hybrid-integration-admission.json]
  - V03。可与独立组并行只读核实。记录实际合入 commit、路径、公共契约、独立审阅和可组合性。逐项确认同一轮资格、版本/source-set、chunk 文本和身份、必要重新核验以及任何拟复用的密集表示兼容。只有 042 草案、规划、现成 dense-only fingerprint 或已重排 Top Context 时，不能给依赖集成准入。
  - 当前 BLOCKED。实际接缝和适用 021 证据齐备后定向补订规划，明确接口、存储和实际路径，通过独立审阅与该组路径及开发授权。实现获准后证据文件随真实实现 PR 写入，记录通过的确切实物和适用范围。

- [ ] T2605 [REQ:V1-C03, V1-C20, V1-C21, V1-C22, V1-C24, V1-C25, V1-C27, V1-C28, V1-C37, V1-C39, V1-C41, V1-X01; FR-001, FR-002, FR-003, FR-004, FR-005] 连接同轮准入、双支真库和一次逻辑重排 [VERIFY:tests/integration/dense-sparse-hybrid-retrieval.test.ts]
  - 前置 T2601 对集成组、T2602/03、T2604 和其定向冻结。V03/V04。以真实 PG18 和已合入适用权威接口证明拒绝项在两支打分及截断前剔除，正常候选含指向精确版本与 source-set 的 chunk；用真实权限、RLS 和已登记角色验证拒绝/撤回/版本漂移。重排用确定性端口替身，核对提交 ID、有限分数、名次、截取；注入少项/多项/跨轮重放/同 ID 异源。
  - 验证预授权缺失及单次许可阻断时逻辑/物理调用均为零；有效有限重试保持载荷，漂移后零新逻辑请求且零陈旧发布。在途物理尝试单独记录。确证空、结果冲突、缺支路、DB/供应商失败可区分。候选入口 `bunx vitest run tests/integration/dense-sparse-hybrid-retrieval.test.ts`；只在定向核对通过后锁定调用和持久化的实际测试方式。

- [ ] T2606 [REQ:V1-C27, V1-C41, V1-X14; V1技术设计 §4.2/§13/§32.13; FR-002, FR-003, FR-005, FR-006] 完成同轮 Stage A 真实技术验收 [VERIFY:tests/evidence/dense-sparse-hybrid-stage-a.json]
  - 前置 T2605、对应环境和明确许可。V05。冻结合成 corpus/query 及期望、真实配置/环境和编号，独立核对本次载荷和重试许可。执行同一次尝试的显式 document/query 020、实际 PG18 vector/sparsevec 读回和双支距离、融合、真实 023 及最终截取。
  - Stage A 证据按 Plan 记录可复算的身份/版本、独立参考和环境清理。缺许可、访问、数据、配置或实际可复算链时单列阻断或未验证。正向证据仅来自当次实际运行。正式 Gold/生产另行记录。

## 验证与收敛

- [ ] T2607 [REQ:V1-C27, V1-C28, V1-X01, V1-X14; FR-001, FR-002, FR-003, FR-004, FR-005, FR-006] 回读权威、验证候选并准备独立 Audit 2 与任务证据 [VERIFY:scripts/verify-all.mjs scripts/guard-static.mjs]
  - V06。候选按组复核精确 base/head、授权路径、计划绑定、静态守卫、自测、spec/change governance、CI 和实际输出。独立机制范围的验证只称其范围。完整 A 技术通过需要 T2602–T2606 的有效证据。
  - 保留独立 Audit 2 exact-head 和真实 CI/治理证据。Owner 合入真实实现后按现行任务证据合入来源、允许变更证明及本任务 VERIFY 合同完成后续 closeout。所有被阻断的任务保持未完成。
