# Slice 34 — Group A 合并后 Policy 当前性 P2 有限 Checklist

仅规划质量核验；继承 [原 Checklist](../checklist.md) 和 [有限 Plan](plan.md)、[Tasks](tasks.md)。[正式协调回签](https://github.com/pyxm1618/xiaoshuyin/pull/387#issuecomment-7573362089) 已解除原编号阻塞。实际候选身份和 Audit 1/Freeze 以 PR 正式记录为准。

- [x] C01 原冻结四件、078、原 Audit 2 与 Main 工程 PASS 保全；仅合并后一个 P2，不重开原 Group A。
- [x] C02 现有 FR-004/006/007、AS/SC、T3402/03/08 与 V1 Phase 5 上游逐项追溯，无新产品/Authority 决策。
- [x] C03 整改合同覆盖三个现有 SQL reader 的独立当前性和适用锁后释放保护，拒绝与合法空值区分；保留现行接口、权限、owner、作用域、Policy 判据和锁序。
- [x] C04 P2-V01–V05 含合法正例、时效边界、必要并发、权限回归、真实 fresh/upgrade/replay、原 ledger/checksum 保全和 exact-candidate 正式证据；禁止测试代替业务授权。
- [x] C05 生产写集唯一新 082，禁止改 078、冻结四件、其他 owner、生产入口、Group B/C 或扩大处理范围。
- [x] C06 082 的完整文件名、id、EXACT/FEATURE 034 已正式协调；079/080/081 归属、#396→#397 窗口及共享迁移/G1 单写边界保全。该预留不等于 Main 已生效授权。
- [x] C07 三份附录和一条 Registry 净差量边界、实际 Blob 冻结、先合规则保全、正式 CI 与独立有限治理核验的判定条件已明确；实际执行结果不在此预签。
- [x] C08 PR-2 依赖顺序、单项实际 RED/GREEN、独立 Audit 2、Main 后验收及原 P2 销项条件明确。无业务/技术范围未决项。

**证据边界：** 上述勾选仅表示有限规划的需求质量与可验证性，不是实施任务完成或正式 CI PASS。实际 PR-1 差量、Head/Blob、Audit 1/Freeze、正式验证及独立治理核验在 PR 记录签发；082 Main 生效及 Owner 开发授权仍是后续门禁。运行时 NOT VERIFIED，Group A 最终技术销项 HOLD，B/C 和生产批准 BLOCKED。
