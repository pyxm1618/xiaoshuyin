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


---

# S18-R01–07 · 后继实施任务候选（未冻结）

原 T1823–T1825 任务行及 VERIFY 不变，已交付事实在 #346 记录中继承；其复选框非本次登记范围。历史 T1801–T1822 保持不变。T1826–T1833 是同一批授权和交付的工程任务，均未实施。下列每一任务适用 R-Plan §2 精确路径、§9 双重授权、历史 T1801 保留门禁。禁止在授权前写 schema/validator/tests。先定向 RED，再真实 GREEN；技术夹具显式 SYNTHETIC，禁止以无标记仿真正式成功、真实家庭数据或假签发作通过证据。

## Read-only preflight（非实现 task）

核对实际 Main/Head、最新 AGENTS/.specify/README、Authority 和 017/027 owner 差异、历史及后继精确四 Blob、Audit 1/Planning Freeze、Owner 专项生效决定与独立开发授权，已生效 EXACT registry、必要实际 CI/Ruleset，确认真实 approval/release gate 仍未获授权。任何非专项豁免的技术/治理条件不能证明即 STOP；不得用 #340 旧专项或一般合并许可代替本次两项决定。后续保持原 PR，不为阶段登记开 PR。

- [ ] T1826 [REQ:V1-C34,V1-X01,V1T-§13.1/§32.6/§32.10,S18-R01,S18-RA01,FR-001,FR-002,FR-003,FR-004,FR-006,FR-009,FR-010,FR-011,FR-012,FR-030,FR-033,FR-037,AS-001,AS-002,AS-014,AS-015,AS-021,AS-022,AS-023,AS-027,AS-028,NS-15,NS-16] Strict formal candidate schema and fixed Git reader [VERIFY:packages/contracts/src/professional-retrieval-gold.ts scripts/validate-professional-retrieval-gold.mjs tests/eval/professional-retrieval-gold-contract.test.ts tests/eval/professional-retrieval-gold-validator.test.ts]
  - 依赖 preflight。复用 #346 schema/hash/core 与实际 Git object checks；精确四文件、完整 inventory 与 strict raw JSON/duplicate key、supported schema_version、release cut、合成严格隔离、formal RESOLVED 非空或 explicit empty。保留原 CLI/函数及 32 tests，新增 RV01 正反证据。无真实 release、无正式 eligibility。

- [ ] T1827 [REQ:V1-C22,V1-C34,V1-X01,V1T-§13.1/§28.10/§32.6,S18-R02,S18-RA02,FR-003,FR-004,FR-005,FR-022,FR-023,FR-032,FR-034,FR-036,FR-040,AS-018,AS-019,AS-023,AS-026,AS-029,AS-030,AS-031,AS-032,FR-013,FR-014,AS-003,AS-004,AS-005,AS-006,AS-007,AS-008,AS-009,AS-021,AS-022,NS-15] Owner resolution contract and exact evidence checks [VERIFY:packages/contracts/src/professional-retrieval-gold.ts scripts/validate-professional-retrieval-gold.mjs tests/eval/professional-retrieval-gold-reference.test.ts]
  - 依赖 T1826。按 R-Plan §4 实际 owner 的 Knowledge/Scene/Staff/qualification/source/policy 与 Gold 专属 exact proof 输入/输出、时间/撤销/scope/完整 hash 绑定。测试注入与正式 facade 隔离，验证 fabricated proof/boolean/Knowledge-only approval/过期/缺失/超时/错误 scope 全部否决。现真实 Gold resolver 未建立，formal 当前路径必须 AUTHORITY_UNAVAILABLE；真实接入另归实际 owner，不创建审批系统。RV02。

- [ ] T1828 [REQ:V1-C22,V1-X01,V1T-§13.1/§32.10,S18-R03,S18-R04,S18-RA03,S18-RA04,FR-024,FR-025,FR-026,FR-030,FR-031,FR-039,FR-041,FR-042,AS-016,AS-017,AS-028,AS-033,AS-035,AS-036,AS-037,NS-17] Immutable history, append-only events and successor [VERIFY:packages/contracts/src/professional-retrieval-gold.ts scripts/validate-professional-retrieval-gold.mjs tests/eval/professional-retrieval-gold-lifecycle.test.ts]
  - 依赖 T1826；与 T1827 协调同一文件。实际临时 Git parent graph 及 canonical 018 paths、完整历史锚、事件链和 successor；检查所有相关 parent edges，篡改/恢复、删重加、改名、缺历史/错误前驱/环/冲突须确切拒绝。RV03，不创建发布 API，不生成真实发布。

- [ ] T1829 [REQ:V1-C22,V1-C34,V1-X01,V1T-§13.1/§32.10,S18-R03,S18-R04,S18-RA03,S18-RA04,FR-024,FR-025,FR-026,FR-031,FR-034,FR-037,FR-038,FR-039,FR-040,FR-041,FR-042,AS-016,AS-017,AS-031,AS-032,AS-033,AS-034,AS-035,AS-036,AS-037] Currentness, affected-only revalidation and fail-closed state [VERIFY:packages/contracts/src/professional-retrieval-gold.ts scripts/validate-professional-retrieval-gold.mjs tests/eval/professional-retrieval-gold-lifecycle.test.ts tests/eval/professional-retrieval-gold-reference.test.ts]
  - 依赖 T1827/28。分开 release/current observation，精确依赖 before/after/affected set、related/unrelated/unknown/no-impact/material/permanent/retire、current evidence proof freshness；缺锚/缺 owner、部分 case 失效、伪造复核不可用于完整 formal。技术状态不冒充真实 CURRENT；RV02/03。

- [ ] T1830 [REQ:V1-C22,V1-C34,V1-X01,V1T-§13.1/§32.6,S18-R02,S18-R05,S18-RA02,S18-RA05,FR-007,FR-008,FR-013,FR-014,FR-015,FR-016,FR-017,FR-018,FR-019,FR-020,FR-021,FR-027,FR-034,AS-003,AS-004,AS-005,AS-006,AS-007,AS-008,AS-009,AS-010,AS-011,AS-012,AS-013,AS-014,AS-020,AS-025,NS-11,FR-010,FR-011,AS-002,AS-018] Privacy, reference integrity and 18-dimension mechanical coverage [VERIFY:packages/contracts/src/professional-retrieval-gold.ts tests/eval/professional-retrieval-gold-privacy.test.ts tests/eval/professional-retrieval-gold-reference.test.ts tests/eval/professional-retrieval-gold-fixtures.ts]
  - 依赖 T1826/27。来源闭集、已知身份/secret/私聊 guard，最小错误输出，真实 privacy/use attestation 另门禁；exact source/requirement/authority refs 与 case/context，18 维逐项 non-vacuous witness 和完整映射，无专业推断/配额/阈值。RV02；真实标签和代表性仍未验。

- [ ] T1831 [REQ:V1-C22,V1-C34,V1-X01,V1T-§13.2/§32.6/§32.10,S18-R06,S18-RA06,FR-018,FR-019,FR-020,FR-021,FR-031,FR-032,FR-033,FR-034,FR-038,FR-040,AS-024,AS-025,AS-026,AS-027,AS-028,AS-031,AS-033,NS-15,NS-16,NS-18,FR-001,FR-009,FR-012,FR-023,AS-001,AS-002,AS-014,AS-015,AS-019] Directly callable typed 018 consumer entry and revalidation [VERIFY:packages/contracts/src/professional-retrieval-gold.ts scripts/validate-professional-retrieval-gold.mjs scripts/validate-professional-retrieval-gold.d.mts tests/eval/professional-retrieval-gold-consumer.test.ts]
  - 依赖 T1826–T1830。实际 import/typed read/validate/project/revalidate，原 CLI 保持；完整 exact inventory、order、labels/gains、failure/affected/history/current identities 与 scope；错误输入/技术 fixture/伪造标记/失效/陈旧不能获 formal。RV04 类型检查与运行时测试，交付 027 T2705 真实 seam 及 T2706 隔离负例能力，保留全部 route/authority/formal 外部门禁，不改 027。

- [ ] T1832 [REQ:V1-X01,V1T-§13/§32.6,S18-R07,S18-RA07,FR-005,FR-027,FR-028,FR-029,FR-032,FR-033,FR-035,NS-01,NS-02,NS-03,NS-04,NS-05,NS-06,NS-07,NS-08,NS-09,NS-10,NS-11,NS-12,NS-13,NS-14,NS-15,NS-16,NS-17,NS-18,AS-026] Bounded negative scope guard and exact implementation binding [VERIFY:scripts/check-slice18-scope.mjs tests/eval/professional-retrieval-gold-scope.test.ts .specify/change-bindings/018-remaining-gold-technical-mechanisms.json]
  - 依赖 preflight、实际批准的 R-Plan §2 path list；与 T1826–31 同批。有限 actual diff，检查 rename 两端、delete、unknown paths、依赖与禁止 runtime/provider/real eval tree，允许/拒绝 synthetic diff 证明非空，使用实际 ownership + new exact binding；无全局治理改动。RV05。

- [ ] T1833 [REQ:V1-C22,V1-C34,V1-X01,V1T-§13.1/§13.2/§32.6/§32.10/§40,S18-R01,S18-R02,S18-R03,S18-R04,S18-R05,S18-R06,S18-R07,S18-RA01,S18-RA02,S18-RA03,S18-RA04,S18-RA05,S18-RA06,S18-RA07,FR-030,FR-031,FR-032,FR-033,FR-034,FR-035,AS-027,AS-028] Full bounded verification and independent Audit 2 handoff [VERIFY:tests/evidence/professional-retrieval-gold-technical.json tests/eval/professional-retrieval-gold-contract.test.ts tests/eval/professional-retrieval-gold-validator.test.ts tests/eval/professional-retrieval-gold-lifecycle.test.ts tests/eval/professional-retrieval-gold-privacy.test.ts tests/eval/professional-retrieval-gold-reference.test.ts tests/eval/professional-retrieval-gold-consumer.test.ts tests/eval/professional-retrieval-gold-scope.test.ts]
  - 依赖 T1826–T1832。实际执行 RV01–06，历史 FR-001–042 / AS-001–037 / NS-01–18 的逐项证据分类与 current owner 缺失事实，保留 #346 证据继承。无新增跳过、无弱化旧测试、exact candidate 6 required CI、actual checkout/parents/tree 和 artifact digest，独立新 Audit 2 / Owner merge / Main 验后分开；真实专业发布/正式评测/provenance 单独记录，未执行不勾。不给本任务提前签 PASS。

## Acceptance Evidence Contract — 后继

[Checklist](checklist.md) 后继矩阵为 planning traceability；开发后逐条填 actual test/evidence result，未验证真实项 BLOCKED/NOT VERIFIED。冻结四 Blob 不因阶段记录或测试成功而改动；原 #340/#346、历史 T1801–T1825 不重新编号或用通用 CI 登记。任务完成证据、技术交付与生产批准分离；独立 Audit 2 对 exact candidate。Owner 专项生效和独立 development authorization 都未签发。
