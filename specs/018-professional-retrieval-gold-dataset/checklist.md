# Slice 18 · 离线结构准入审查清单

> Author 自检及 Analyze。独立 Audit 1、Planning Freeze 和 Owner 开发授权待定。以下证据限于本地规划候选。

## Requirements quality

- [x] 一个 Slice、一个 Gold 格式。未发生专项生效决定时，历史 T1801 仍禁止所有实现，包括结构段。原范围和 027 继续适用原门禁。
- [x] 范围限于离线 schema、固定提交读取、结构与合成证据。合成专用路径中的 manifest 有经内容哈希绑定的显式标记，输出状态只描述结构。
- [x] 017 资料的精确版本、来源和 Scene 包身份有规范投影，知识状态与 Gold 状态分别建模。
- [x] 五个验收场景均有真实后续验证入口，待报告结构测试结果。
- [x] 权威结果、真实数据接收和技术结构各有独立依据。
- [x] 确定一个新 product 文件的 EXACT 路径，scripts/tests 沿固定路径分类，无广泛路径或第二份权威。
- [ ] 独立 Audit 1 按确切四 Blob 核查，通过后登记 Planning Freeze。
- [ ] 独立 Audit 1 与冻结完成后，Owner 在 PR 1 签发本后继专项生效决定。
- [ ] PR 1 的有限归属正式合入并验后，Owner 另行授权该结构段实施。

### Owner 决定记录

当前状态为未签发。规划获准起草。正式归档位为 PR 1 的 Owner 独立评论或审阅“018 离线结构后继生效决定”。应记录旧、新 Spec/Plan/Checklist/Tasks 的精确 Blob，限定 S18-O01–05、T1823–T1825，唯一产品路径为 `packages/contracts/src/professional-retrieval-gold.ts`，辅助路径以 Plan 表为准。原范围及 027 维持原门禁。PR 1 合入、路径生效或一般开发授权不能替代该记录。

## Cross-artifact analysis

| 要求 | 计划 | 任务与观察方式 |
| --- | --- | --- |
| S18-O01 | Contract boundary、V01/V04 | T1823、T1825。对四种形状做正反验证，Gold 自身 lifecycle 与 review/validity 分离。 |
| S18-O02 | Contract boundary、V02/V04 | T1824、T1825。冻结提交读回，文件路径、对象、版本失败，工作区变化不改结果。 |
| S18-O03 | Contract boundary、V01/V02/V04 | T1823–T1825。确定性摘要、重复与矛盾拒绝、精确跨文件引用。只接受 RESOLVED/UNRESOLVED 作为标签枚举，预期为空需 RESOLVED 且无正例。权威状态维持 UNAVAILABLE。 |
| S18-O04 | Constitution Check、Contract boundary、V01/V04 | T1823、T1825。实际 017 lifecycle/review/validity，加正例角色及快照资格。V01 验证负例角色、资格为 false、无效 label_state 与空列表矛盾重算摘要仍失败。 |
| S18-O05 | Implementation and paths、V02–V04 | Read-only preflight、T1823–T1825。临时本地 Git 合成结构、限路径、无真实发布与运行。V01/V02 都须拒绝缺标及错标的重算摘要工件，先验标记再读其余文件。 |

历史四件只存在于 018 冻结分支，基线 Main 尚无本目录。本候选沿同一 feature ID 落下有界规划四件，历史任务不重新编排，不引入另一套适用范围重叠的规格。继续使用历史正向发布验收语义。具体用语修正覆盖历史 Spec §§10、11.3、C18-13 对 017 流程状态的旧示例以及 T1801 对当前 Authority 的再读，不更改生产资格条件。

### Independent review focus

1. 核查合成目录、manifest 字面量和哈希绑定，确认读者与结构校验都拒绝缺标和错标。
2. 审查历史 hash contract 和细粒度 017 状态是否留下双重解释。
3. 审查缺对象、错误身份、错误来源摘要和审批占位是否都拒绝放行。
4. 审查 PR 1 是否只含本目录四件和有限 EXACT 归属，是否把批准规划、归属合入或一般授权误作后继生效决定。按 Plan V03 核对独立决定、归属及单独实施授权的先后。
5. 审查遗留正式门禁。#58/#59 最终专项独立回执尚未定位。目标环境的批准与资格回读、`DIGITAL_USE/v1` 真实绑定和代表性均待 #268。缺项继续阻塞完整 T1801。

原始入口为 [#268 D6 材料接收](https://github.com/pyxm1618/xiaoshuyin/pull/268#issuecomment-7336920455)。Staff/部署线提供同环境任命和可审计资格。Reviewer/D6 提供逐版本审批、真实来源与有效期。017/Scene 线提供 exact PUBLISHED/CURRENT/VALID 版及实际包绑定和授权消费回读。


---

# S18-R01–07 · 后继 Requirements Checklist / Analyze（规划候选）

本段只补剩余技术规划。上文原 #340 Checklist 完整保留，历史未签发文字不能被理解为撤销已签发的旧决定，或批准本次后继。当前仅候选，Audit 1、Planning Freeze、Owner 专项生效和独立开发授权均未完成。

## Requirements quality / initial analysis

- [x] 远端初始 Main/Head、Spec Blob、PR #348 唯一入口与 AI 1 正式交接核对；原 Spec prefix 及 #340 四件身份一致。
- [x] #340、#346 merged 与实际 contracts/CLI/测试路径已定位；S18-O01–05/T1823–25 的交付证据继承，原合成语义不变。
- [x] 规划范围仅 S18-R01–07，不重做历史任务；T1826–T1833 一批，全部未授权；T1801 保留。
- [x] 实际唯一 EXACT ownership + scripts/tests fixed classification 支持 Mode A 方案；纯 contracts 与离线 Git script 分工明确，直接 typed import，不改 barrel/dependencies。
- [x] 已确定真实 Knowledge proof 不可替代 Gold proof，Digital Use v1 exact binding empty，正式 eligibility 无真实 Gold/current observation 不能产生。
- [x] 027 T2705–T2708 分离实际 owner reader 缺口、route/permission/current authority/trace 及 formal quality gates；本段不改 027。
- [x] 历史 FR/AS/NS 逐 ID 规划矩阵覆盖，明确已实现子集、新技术、真实条件、其他 owner；不宣称真实专业标签/发布/当前批准。
- [ ] 对全部四 Authority、历史冻结 Plan/Checklist/Tasks、017/027 当前完整消费合同和实际代码进行完整最终人工语义复核；本候选已获取全文、核查相关条款与实际接口，但尚不以局部摘录/自动匹配替代完整通读。
- [ ] 在真实仓库工作副本执行最新治理命令与范围核验；当前无本地工作副本，不得把静态文本检查称作本地治理 PASS。
- [ ] 核对本候选实际四 Blob、exact Head、正式六项 CI 及 checkout/Tree；完成 Analyze 最终反例与 Audit 1。无证据不签 PASS。
- [ ] Planning Freeze（仅在 Audit 1 达标后）；Owner 专项生效、Owner 独立开发授权均为后续独立决定。

## Cross-artifact analysis / new requirements

| Frozen requirement | R-Plan | tasks | evidence |
| --- | --- | --- | --- |
| S18-R01 / RA01 | §3 | T1826,T1833 | RV01/RV06；strict raw JSON、完整 exact Git/corpus/case、旧合成回归 |
| S18-R02 / RA02 | §4 | T1827,T1829,T1830,T1833 | RV02/RV03；owner facts vs real authority，fake/revoked/stale fail closed |
| S18-R03 / RA03 | §5 | T1828,T1829,T1833 | RV03；当前锚、affected-only、复核/invalid/retirement |
| S18-R04 / RA04 | §5 | T1828,T1829,T1833 | RV03；实际 DAG 中间篡改/删重加/merge、append-only、successor |
| S18-R05 / RA05 | §4/§6 | T1830,T1833 | RV02；隐私/source/refs/18 dimensions |
| S18-R06 / RA06 | §7 | T1831,T1833 | RV04；实际可 import typed owner seam 与 027 bounded handoff |
| S18-R07 / RA07 | §2/§8/§9 | T1832,T1833 | RV05/RV06；non-vacuous path guard、旧 32 回归、精确证据 |
| C18-R01–05 | §1–2/§9 | Read-only preflight,T1833 | 历史四件/专项、同批交付、外部真实门禁及负范围 |

## Historical exact traceability ledger

I = #346 可继承的已交付机械子集（不是历史完整 task PASS）；N = 本轮后继实际待实施任务；E = 仍须真实 professional content/reviewer/source/use/current proof/release；O = 既有 other owner。每行均须实际实现后以 RV01–06 的具体测试/证据或外部未验理由回填到 technical evidence，不回写已冻结规划。当前 N 均 NOT RUN；E 均 BLOCKED/NOT VERIFIED；O 不由 018 实施。FR 42、AS 37、NS 18 全部保留，不宣称历史全量完成。

| Historical ID | I inherited sub-scope | N tasks | 本轮机械验收 | E/O/保留 |
| --- | --- | --- | --- | --- |
| FR-001 | I: 单一 018 schema/owner | T1826, T1831 | 同一 canonical owner；无二格式 | O:027 不重定义 |
| FR-002 | I: 版本/hash | T1826 | 固定正式身份及 raw blobs | E:真实发布 |
| FR-003 | I: corpus hash | T1826, T1827 | 完整 inventory、实际 owner refs | E:真实 corpus |
| FR-004 | I: exact Knowledge refs | T1826, T1827 | 真实 source/id/version/hash resolution | E:017 真实版本 |
| FR-005 | I: 无 Knowledge body store | T1827, T1832 | 引用而非复制 | O:017 |
| FR-006 | I: case id/hash | T1826 | 完整 manifest index、原始语义 | E:正式 case |
| FR-007 | I: origin enum | T1830 | 来源 guard 与引用 | E:真实 source/use |
| FR-008 | — | T1830 | 已知 PII/私聊/secret guard | E:隐私 attestation |
| FR-009 | I: PRIMARY/SUPPORTING、理由 | T1826, T1831 | 正式 resolved grades | E:真实标签 |
| FR-010 | I: forbidden reason/ref | T1826, T1830 | exact 禁项与引用 | E:专业标注 |
| FR-011 | I: expected_empty 单向约束 | T1826, T1830 | 正式 resolved 空/正例双向 | E:真实无结果判断 |
| FR-012 | I: RESOLVED/UNRESOLVED | T1826, T1831 | UNKNOWN 不转非相关 | E:专业决断 |
| FR-013 | I: context/hard filters shape | T1827, T1830 | owner 解析与 witness | E/O:实际规则/027 |
| FR-014 | I: 三轴及负成员 role | T1827, T1830 | 非发布/退役维度 | E:实际负例 |
| FR-015 | I: 禁项结构 | T1830 | 专业错误近似项 witness | E:实际判断 |
| FR-016 | I: reason/dimension | T1830 | 否定/排除 witness | E:真实语义 |
| FR-017 | I: origin/dimension 形状 | T1830 | 术语/改写覆盖 | E:专业代表性 |
| FR-018 | — | T1830, T1831 | 同一 exact benchmark projection | O:027 真实同组运行 |
| FR-019 | I: 分级标签 | T1830, T1831 | grade ordinal projection | O:027 metrics |
| FR-020 | I: filter/forbidden shapes | T1830, T1831 | 独立禁项投影 | O:027 leakage |
| FR-021 | I: exact labels | T1830, T1831 | 同一输入可前后对照 | O:027 rerank |
| FR-022 | I: binding hash/coverage | T1827 | 真实 Gold proof binding 合同 | E:实际审批 |
| FR-023 | I: synthetic no authority | T1827, T1831 | fake provider/status/跨范围拒绝 | E:真实独立签发 |
| FR-024 | — | T1828, T1829 | 不可变 release/history | E:正式历史 |
| FR-025 | I: self predecessor 拒绝 | T1828, T1829 | 精确 successor/实质变化 | E:新版本批准 |
| FR-026 | I: Gold lifecycle shape | T1828, T1829 | intentional retirement、历史可读 | E:真实 retirement |
| FR-027 | I: 无 threshold | T1830, T1832 | 禁止新增阈值 | O:027 审批 |
| FR-028 | I: 无 retrieval | T1832 | 精确负范围 | O:024–027 |
| FR-029 | I: 无 DB/migration | T1832 | 负范围 | — |
| FR-030 | I: canonical hash + offline CLI | T1826, T1828, T1833 | 严格正式/历史可重复及实际验证 | E:正式 read-back |
| FR-031 | I: 结构摘要 | T1828, T1829, T1831, T1833 | 精确 release+current evidence identity | O:027 记录实际 run |
| FR-032 | I: 结构不等于批准 | T1827, T1831, T1832, T1833 | 无业务权限提升 | O:原各 Authority |
| FR-033 | I: SYNTHETIC 物理/标记隔离 | T1826, T1831, T1832, T1833 | formal/technical 不可提升 | — |
| FR-034 | I: source-set hash | T1827, T1829, T1830, T1831, T1833 | 精确来源与依赖 | E:真实 source records |
| FR-035 | I: 未建平台 | T1832, T1833 | scope guard | — |
| FR-036 | I: reviewer 字段 shape | T1827 | 真实 assignment/qualification 合同 | E:真实 owner |
| FR-037 | I: 分立轴 | T1826, T1829 | release vs current | E:真实状态 |
| FR-038 | — | T1829, T1831 | NEEDS_REVIEW 不可 formal | E:真实 current |
| FR-039 | — | T1828, T1829 | affected-only exact graph | E:真实变化 |
| FR-040 | I: binding consistency/effective shape | T1827, T1829, T1831 | 当前/撤销/expiry fail closed | E:实际 proof |
| FR-041 | — | T1828, T1829 | 复核结果/后继/永久失效 | E:真实复核 |
| FR-042 | — | T1828, T1829 | append-only、旧 identity 保留 | E:真实历史 |
| AS-001 | I: 正例 shape | T1826, T1831 | exact PRIMARY 不复制 body | E:真实案例 |
| AS-002 | I: grade enum | T1826, T1830, T1831 | PRIMARY+SUPPORTING witness | E:真实标签 |
| AS-003 | I: scene/reason shape | T1827, T1830 | wrong scene exact witness | E/O:真实 Scene |
| AS-004 | I: stage shape | T1827, T1830 | wrong stage witness | E:真实标签 |
| AS-005 | I: age shape | T1827, T1830 | age/development witness | E:真实标签 |
| AS-006 | I: package identity | T1827, T1830 | incompatible version witness | E:真实版本 |
| AS-007 | I: CANDIDATE 非正例 | T1827, T1830 | non-PUBLISHED witness | E:真实成员 |
| AS-008 | I: 非发布非正例 | T1827, T1830 | 旧 REVIEWED 概念按 017 轴 | E:真实成员 |
| AS-009 | I: RETIRED 非正例 | T1827, T1830 | retired witness | E:真实成员 |
| AS-010 | I: negation reason | T1830 | negation witness | E:真实专业语义 |
| AS-011 | I: exclusion reason | T1830 | exclusion witness | E:真实专业语义 |
| AS-012 | I: query origin enum | T1830 | terminology/paraphrase witness | E:真实等义 |
| AS-013 | — | T1830 | Digital Use lexical/dense witness | E/O:专业/027 |
| AS-014 | I: empty constraint | T1826, T1830, T1831 | resolved explicit empty | E:真实无结果 |
| AS-015 | I: unresolved release 拒绝 | T1826, T1831 | UNKNOWN 不作负例 | E:专业判断 |
| AS-016 | I: corpus hash mismatch | T1828, T1829 | related drift/旧 hash | E:真实变化 |
| AS-017 | — | T1828, T1829 | immutable successor | E:真实后继 |
| AS-018 | I: 合成无批准 | T1827, T1830 | AI draft 不签发 | E:真实 review |
| AS-019 | I: 无权威结果 | T1827, T1831 | 候选自评分拒绝 | E/O:真实 reviewer |
| AS-020 | — | T1830 | private text/identifier guard | E:真实 attestation |
| AS-021 | I: 版本别名拒绝 | T1826, T1827 | 所有浮动 refs 拒绝 | — |
| AS-022 | I: missing member 拒绝 | T1826, T1827 | 实际 owner ref 缺失拒绝 | E:真实读取 |
| AS-023 | I: artifact/hash mismatch | T1826, T1827 | 完整 proof hash 关系 | E:真实审批 |
| AS-024 | — | T1831 | 同一完整 inventory projection | O:027 实际比较 |
| AS-025 | I: forbidden shape | T1830, T1831 | 禁项与 hard-filter 独立投影 | O:027 观测泄漏 |
| AS-026 | I: 无权威结构 | T1827, T1831, T1832 | 无业务修改/授权 | O:既有 owner |
| AS-027 | I: synthetic-only | T1826, T1831, T1833 | 隔离技术/正式 | — |
| AS-028 | I: exact Git read | T1826, T1828, T1831, T1833 | 唯一 introduction/读回 | E:实际发布读回 |
| AS-029 | I: capability literal | T1827 | wrong capability/Staff 拒绝 | E:真实 Staff |
| AS-030 | I: qualification/scope shape | T1827 | canonical scope mismatch 拒绝 | E:真实资格 |
| AS-031 | — | T1827, T1829, T1831 | 撤销/过期/current 不可证拒绝 | E:实际权威 |
| AS-032 | I: binding hash check | T1827, T1829 | approval hash drift | E:真实 proof |
| AS-033 | — | T1828, T1829, T1831 | RELEASED+NEEDS_REVIEW 阻断 | E:真实复核 |
| AS-034 | — | T1829 | unrelated 不误伤 | E:真实依赖 |
| AS-035 | — | T1828, T1829 | no impact 追加记录/真实证据 | E:真实复核 |
| AS-036 | — | T1828, T1829 | material successor | E:真实后继审批 |
| AS-037 | — | T1828, T1829 | permanent INVALID/intentional retirement | E:真实决定 |
| NS-01 | I: #346 scoped delivery did not add forbidden scope | T1832 | pgvector/vector schema — must reject forbidden delta/behavior | 保持禁止 |
| NS-02 | I: #346 scoped delivery did not add forbidden scope | T1832 | sparsevec/DashScope — must reject forbidden delta/behavior | 保持禁止 |
| NS-03 | I: #346 scoped delivery did not add forbidden scope | T1832 | pg_jieba/dictionary — must reject forbidden delta/behavior | 保持禁止 |
| NS-04 | I: #346 scoped delivery did not add forbidden scope | T1832 | retrieval/ranking/reranking/fusion — must reject forbidden delta/behavior | 保持禁止 |
| NS-05 | I: #346 scoped delivery did not add forbidden scope | T1832 | embedding/reranker provider — must reject forbidden delta/behavior | 保持禁止 |
| NS-06 | I: #346 scoped delivery did not add forbidden scope | T1832 | Promptfoo/DeepEval/Phoenix — must reject forbidden delta/behavior | 保持禁止 |
| NS-07 | I: #346 scoped delivery did not add forbidden scope | T1832 | AI runtime/model registry/gateway — must reject forbidden delta/behavior | 保持禁止 |
| NS-08 | I: #346 scoped delivery did not add forbidden scope | T1832 | user-facing AI — must reject forbidden delta/behavior | 保持禁止 |
| NS-09 | I: #346 scoped delivery did not add forbidden scope | T1832 | new Knowledge/Intervention owner — must reject forbidden delta/behavior | 保持禁止 |
| NS-10 | I: #346 scoped delivery did not add forbidden scope | T1832 | new Authorization/Consent/Compliance/Safety owner — must reject forbidden delta/behavior | 保持禁止 |
| NS-11 | I: #346 scoped delivery did not add forbidden scope | T1830, T1832 | real family/minor dataset — must reject forbidden delta/behavior | 保持禁止 |
| NS-12 | I: #346 scoped delivery did not add forbidden scope | T1832 | generic Staff/RBAC/CMS/workflow/Eval registry — must reject forbidden delta/behavior | 保持禁止 |
| NS-13 | I: #346 scoped delivery did not add forbidden scope | T1832 | production DB migration — must reject forbidden delta/behavior | 保持禁止 |
| NS-14 | I: #346 scoped delivery did not add forbidden scope | T1832 | candidate/threshold selection — must reject forbidden delta/behavior | 保持禁止 |
| NS-15 | I: #346 scoped delivery did not add forbidden scope | T1826, T1827, T1831, T1832 | floating latest/current — must reject forbidden delta/behavior | 保持禁止 |
| NS-16 | I: #346 scoped delivery did not add forbidden scope | T1826, T1831, T1832 | synthetic as production quality — must reject forbidden delta/behavior | 保持禁止 |
| NS-17 | I: #346 scoped delivery did not add forbidden scope | T1828, T1832 | in-place release mutation — must reject forbidden delta/behavior | 保持禁止 |
| NS-18 | I: #346 scoped delivery did not add forbidden scope | T1831, T1832 | Gold as business eligibility — must reject forbidden delta/behavior | 保持禁止 |

## Historical task disposition

| Historical task | disposition |
| --- | --- |
| T1801 | 原 16 predicates/STOP 继续有效；专项仅可绑定新技术任务并显式限定真实正向例外 |
| T1802 | #346 canonical layout；T1826 正式读取补齐 |
| T1803–T1807 | #346 结构/哈希/正负/硬过滤形状；T1826/27/30 正式/真实引用/coverage 技术补齐 |
| T1808 | T1827/29 exact Gold proof/current contract；真实 reviewer/qualification/approval blocked |
| T1809 | T1828/29 history/event/affected-only；真实决策和历史待 owner |
| T1810 | #346 结构 CLI；T1826–31 正式 candidate、历史、reference、current、privacy、projection 与原因码 |
| T1811 | T1830 mechanical privacy；实际 attestation/use blocked |
| T1812 | #346 exact member/version；T1826/27/30 real ref contract |
| T1813 | #346 isolation；T1826/31 formal path no laundering |
| T1814–T1815 | T1830/31 coverage/projection；真实代表性/专业标签/027 实际消费保留 |
| T1816 | T1832 exact scope guard、非空测试 |
| T1817 | #346 hash tests；T1826/28 raw bytes/history 增补 |
| T1818 | T1828/29 actual temp Git lifecycle/impact/successor |
| T1819 | T1827/30 privacy/reference/authority negative |
| T1820 | 本 97 ID 矩阵，T1833 实际证据逐项；完整历史真实项不勾 |
| T1821–T1822 | T1833 本批实际 full regression/Audit 2 handoff；完整历史验收须真实 gate |
| T1823–T1825 | #346 已交付；仅必要兼容回归，原任务、审计及授权范围保留 |
 
## Audit 1 / freeze readiness

重点反证检查：是否允许 public caller 伪造当前 Gold authority；是否把 Knowledge proof 或 fixture status 当 Gold；是否仅比较最终 tree 而漏中间改动/父链；是否允许缺证据推出无影响；是否把机械 coverage 当专业代表性；是否在 scripts 隐藏业务 runtime；是否新增 production path/依赖/真实 eval 文件；是否宣称 027 route/formal 全完成；是否保持 T1801 原门禁。任一未解决不得签发 Audit 1 FINAL PASS。当前候选仍须实际验证。

Owner 待签（不是已经签发）：历史 57549538 四 Blob、#340 四 Blob、新后继四 Blob、R01–07/RA01–07/C18-R01–05、T1826–T1833、R-Plan §2 精确 paths 与 RV01–06、保留真实专业/发布/027 门禁的限定专项生效决定；单独 Owner 开发授权在专项有效且所有适用技术治理前提通过后登记。原 #348 保持 Draft；不得自行实施或合并。


### 本轮静态交叉复核（候选，非 Audit 1 签发）

矩阵 97 行（42 FR / 37 AS / 18 NS）与 T1826–T1833 的历史需求标签进行双向核对；补齐 28 个矩阵指向任务的 `[REQ:]` 漏挂、20 个任务指向矩阵的漏挂。最终双向引用无缺项。此检查仅为文本级静态核验；完整语义核验、本地治理命令及正式 exact-head CI 尚须取得证据，不等同 Audit 1 FINAL PASS 或 Planning Freeze。
