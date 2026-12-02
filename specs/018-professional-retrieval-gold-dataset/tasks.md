# Slice 18 · 离线结构准入任务

> 本文件只规划独立的结构段。使用 T1823–T1825，以保留历史冻结 T1801–T1822 的身份和未授权状态。当前任务均未开始，未达到 Freeze 或 Implement Gate。

## Read-only preflight

依次核对独立 Audit 1 与 Planning Freeze、PR 1 中 Owner 专项生效决定（准确旧、新四 Blob，S18-O01–05、T1823–T1825、唯一 EXACT 产品路径与允许的辅助路径）、PR 1 正式 CI、Owner merge 与 Main 验后和归属生效、Owner 单独实施授权。回读最新 Main 和四份受审规划 Blob，证明原 T1801–T1822、原真实范围及 027 仍适用原门禁。任一缺失继续执行原停线，包括禁止写 schema、校验器和测试。此治理检查单独记录，避免把它作为实现任务申报完成。

## Implementation sequence

- [ ] T1823 [REQ:V1-C34,V1-X01;V1T-§13.1/§32.6;S18-O01,S18-O03,S18-O04,S18-O05;S18-A01,S18-A02,S18-A04,S18-A05] 结构合同、017 语义与交叉验证 [VERIFY:tests/eval/professional-retrieval-gold-contract.test.ts packages/contracts/src/professional-retrieval-gold.ts]
  - 依赖 Read-only preflight。先验证可机械检测错误与矛盾的 RED，再实现四输入合同、canonicalJsonV1 哈希和精确引用。V01 验证分立状态、正例三状态与角色及快照资格合取、标签严格枚举和 expected_empty 的解析与空列表条件。负例工件重算摘要仍拒绝，内容、版本、来源与引用不一致也拒绝。纯结构校验拒绝缺失或错误的 `fixture_kind`，包括重算整组摘要后仍自洽的工件。

- [ ] T1824 [REQ:V1-C34,V1-X01;V1T-§32.6/§32.10;S18-O02,S18-O03,S18-O05;S18-A01,S18-A02,S18-A03] 固定提交读取与结构结果输出 [VERIFY:tests/eval/professional-retrieval-gold-validator.test.ts scripts/validate-professional-retrieval-gold.mjs]
  - 依赖 T1823。V02 先覆盖两个不同提交、工作区变动、缺文件、版本别名、目录逃逸、symlink 和摘要重算后缺标或错标，再做实际 Git 读取。读完 manifest 即检查标记，失败时不取其余文件。只输出结构结论及精确身份。无真实资料、审批或当前有效性断言。

- [ ] T1825 [REQ:V1-C34,V1-X01;V1T-§32.6/§32.10;S18-O01,S18-O02,S18-O03,S18-O04,S18-O05;S18-A01,S18-A02,S18-A03,S18-A04,S18-A05] 有界证据、路径与审计交接 [VERIFY:tests/eval/professional-retrieval-gold-contract.test.ts tests/eval/professional-retrieval-gold-validator.test.ts .specify/change-bindings/018-professional-retrieval-gold-structure.json]
  - 依赖 T1823–T1824。重跑 V01–V04，记录 exact head、命令及结果和合成输入出处。未满足任一验收前不报告结构交付。提交新的独立 Audit 2 与 Owner 合并流程。

## Acceptance Evidence Contract

本阶段没有实现证据、任务签发或生产授权。只有符合当前机器规则的真实合入证据可登记任务完成，规划、路径入库及先行授权均单独记录。
