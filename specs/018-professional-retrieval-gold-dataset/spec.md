# Slice 18 · 离线 Gold Dataset 结构准入候选

> Phase 3，专业知识与 AI。状态为规划候选，待独立 Audit 1。Owner 仅批准本候选的规划工作。

## Upstream Traceability

| 来源 | 本段投影 |
| --- | --- |
| 总产品需求 §Professional Authority；V1 产品需求 §Professional Reviewer / Legal Authority、V1-C34、V1-X01 | 专业标签和 rubric 由真实、可核验的专业审批决定。Staff 任命、专业资格、批准和发布各有来源。 |
| 总体技术架构 §Professional Authority、V1 RAG 方案选择；V1 技术设计 §§13.1–13.2、28.10、32.6、32.10、38 Phase 3 | A/B/C 以后使用同一个 Gold Dataset 和精确语料。离线机械验证与生产放行是独立验收。 |
| [Slice 18 历史冻结](https://github.com/pyxm1618/xiaoshuyin/tree/575495386d52f58a690155f103107ae0afa9bd6d/specs/018-professional-retrieval-gold-dataset) §§9–14、26.2；[017 当前合同](../017-professional-knowledge-foundation/spec.md) §§Lifecycle、Reviewer、Family Consumption | 接续同一个 018 工件格式。真实专业依赖继续按 T1801，知识状态与身份采用 017 当前语义。 |

四 Authority Blob 以本次 Main 为基准。总产品 97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29，总体技术 f2e1589e3f87d1970f5ce342887fc7d3bf95dee4，V1 产品 139cbe39153fcc5303b46a9d0f2b77e37a547030，V1 技术 f84ed89710bf040500f520e5b6e82362c2cd5a26。

## Scope

本候选只为既有 Slice 18 定义一次有界的离线结构交付，沿用相同 feature ID。历史冻结 T1801–T1822、验收和签发门禁当前仍全部有效。原 T1801 未通过时禁止任何实现，包括 schema、validator 和测试。当前批准只允许起草本后继候选。若 Owner 在独立 Audit 1 和 Planning Freeze 后单独明确签发本后继生效决定，只有该决定绑定的 S18-O01–05 和 T1823–T1825 可进入独立实施门禁。之后仍须 Mode B 精确归属正式合入并验后，且取得 Owner 单独的实施授权。结构验收最高状态为 `STRUCTURE_ONLY`。

- **S18-O01 结构合同。** 沿用历史冻结的四份 JSON 逻辑形状和哈希语义。定义严格的 manifest、corpus manifest、cases 和 review bindings 输入，以及能够区分结构结果和权威状态的输出。保持 Gold 自身 lifecycle 与 review/validity 分离。结构检查只核对审批引用和精确哈希绑定，签发真实性和当前有效性未经核验，输出权威状态统一为 UNAVAILABLE。
- **S18-O02 固定版本读取。** 输入为本地 Git 仓库、完整提交 OID 和精确 dataset_version。只读取该提交中合成结构夹具专用目录下的四组普通文件，校验目录与工件身份。拒绝分支及标签名、短 SHA、`latest` / `current`、目录逃逸、缺件及非普通文件。Git 工作区修改不能改变读取结果。路径和内容都取自指定提交，无网络获取。
- **S18-O03 结构一致性。** 校验确定性 SHA-256、自哈希排除、跨文件版本和引用、case 唯一性、缺件、同一项正负重叠和标签状态。沿用历史序列化枚举 `label_state=RESOLVED|UNRESOLVED`。UNKNOWN 表达未解析语义，不能写作枚举值。仅当 `label_state=RESOLVED` 且 `expected_relevant` 为空时可设 `expected_empty=true`；拟发布形状的 case 也必须是 RESOLVED。结构可解析但权威不明时，返回 `STRUCTURE_ONLY` 与 `authorityStatus=UNAVAILABLE`。位置或内容错误返回有明确原因的 `STRUCTURE_INVALID`。固定版本读取也不构成对当前有效性的重新核验。
- **S18-O04 017 精确元数据。** 知识稳定身份为 `knowledgeId + semanticVersion`。版本成员绑定 `contentHash`、`sourceSetHash`、精确 Scene/package，并分开表达 lifecycle、review、validity。知识 lifecycle 采用 `CANDIDATE/PUBLISHED/SUPERSEDED/RETIRED/EXPIRED`，review 采用 `PENDING/CURRENT/NEEDS_REVIEW`，validity 采用 `UNKNOWN/VALID/INVALID`。正例成员须同时为 `PUBLISHED/CURRENT/VALID`、`fixture_role=PRODUCTION_MEMBER` 和 `production_eligible_at_snapshot=true`。即使三个状态均满足，`NEGATIVE_FILTER_FIXTURE` 也只能用于排除结构，不能出现在正例。历史 Spec §§10、11.3、C18-13 的 Knowledge `DRAFT/REVIEWED` 统一解释为“未发布或当前不符合资格”的测试概念，不是 017 字段值。Gold artifact 的 `DRAFT` 仍是自身 lifecycle。结构断言不产生真实资格。
- **S18-O05 合成与隔离。** 测试在临时本地 Git 仓库的合成专用路径生成四文件工件。每组工件的 `manifest.json` 必须有 `fixture_kind: "SYNTHETIC"`，该字段与其余内容一起参与 `manifest_hash`。固定版本读取器在加载其余文件之前核对标记，独立结构校验也必须核对。缺失或错误标记即使所有摘要重新计算一致，也返回 `STRUCTURE_INVALID`。零真实家庭数据、专业语料与专业 Gold 标签。当前范围不接入 DB、RLS runtime、服务、provider、模型、Promptfoo、027、发布目录或生产应用，也不引入依赖或新的权威登记。暂不实现 retirement/revalidation 事件处理、语料代表性判定、真实 approval resolve 或当前有效期判定。

后继生效决定必须绑定旧、新 Spec、Plan、Checklist、Tasks 四 Blob、T1823–T1825 及唯一拟登记产品路径 `packages/contracts/src/professional-retrieval-gold.ts`。未签发该决定时，结构工作继续受原停线约束。PR 1 合入或一般开发授权本身不足以让后继生效。历史任务 T1801–T1822、完整 Slice 18 及 027 均沿原门禁。历史遗留的 017 生命周期投影在本段由 S18-O04 收敛，完整规划重开时继续对历史条款逐项收敛。

## Acceptance Scenarios

| 场景 | 可观测结果 |
| --- | --- |
| S18-A01 正确合成结构与固定提交、同版第二次读取 | 两次结果完全相同，输出锁定提交、精确版本与摘要，以及 `STRUCTURE_ONLY/UNAVAILABLE`。 |
| S18-A02 伪造成功状态、填满合成签发字段、删除或替换合成标记 | 合法标记仍只允许结构结果。缺失或错误标记在结构校验和固定读取都失败，即使重算全部摘要也一样。 |
| S18-A03 版本别名、缺件、换文件为 symlink、工作区有未提交改动 | 前三类明确失败，工作区不干扰固定提交结果。提交必须已在本地存在。 |
| S18-A04 改内容、版本、来源摘要、审批引用、重复 case 或重叠正负项 | 不接受哈希、引用或状态矛盾。JSON 对象字段重排不改变语义哈希。 |
| S18-A05 两层状态混用、当前状态看似合格的负例夹具冒充正例，或标签与预期为空矛盾 | 检查正例角色、快照资格与三个状态。拒绝 Knowledge DRAFT/REVIEWED、正例引用 NEGATIVE_FILTER_FIXTURE、序列化 UNKNOWN，以及 UNRESOLVED 或有正例时声称预期为空。重算摘要仍拒绝。 |

## Acceptance Evidence

S18-A01–05 由 Plan V01–V04 和 Tasks 明示覆盖，后续独立 Audit 2 回读确切实现、目标测试结果与正式 CI。本轮仅形成规划候选。生产及专业审批材料仍由 [D6 现有接收包](../phase5-d6-real-external-authority-content/contracts/real-authority-intake.md) 和 [#268 交接](https://github.com/pyxm1618/xiaoshuyin/pull/268#issuecomment-7336920455) 分别收取实际任命与资格、逐版审批和来源、同环境发布与普通角色消费证据。


---

# Slice 18 · 剩余技术机制后继 Spec（2026-12-04）

> 同一 feature `018-professional-retrieval-gold-dataset`，Phase 3。本后继仅 Specify / Clarify / Spec Freeze；前述 S18-O01–05 原文完整保留，解释为已交付结构段的历史冻结。以下 S18-R01–07 是独立有限后继技术需求，不重新冻结或重写旧验收。本后继 Spec Freeze 仅冻结范围与验收，**不构成专项生效、Planning Freeze、开发授权、真实 Gold 发布或完整 T1801 PASS**。任何实现仍受原停线，直到后述 Owner 精确专项裁决及开发门禁全部满足。

## Upstream Traceability / 基线

- 四 Authority 沿本文件前述精确 Blob，直接复核于 Main `11f31cdab2c5f8873d663a777db4a6d022a38a5f`。总产品需求 §Professional Authority、生命周期与 review/validity；V1 产品需求 §Professional Reviewer / Legal Authority、V1-C22/C34、V1-X01；总体技术架构 §§11.1–11.5、19A.2；V1 技术设计 §§13.1–13.2、28.10、32.6、32.10、38 Phase 3、40。不改 Authority。遵守 AGENTS.md（`59eded2a82db4d046b329f7d07044b24dbc40510`）及 .specify/README.md（`81dd80d8e7c216cf15927ce06ddab957f629d509`）的 #330/#341 规则。
- 历史冻结 [575495386d52f58a690155f103107ae0afa9bd6d](https://github.com/pyxm1618/xiaoshuyin/tree/575495386d52f58a690155f103107ae0afa9bd6d/specs/018-professional-retrieval-gold-dataset)：Spec `1d18fa97a29b3a26d3ff9b0da8dbaf4007649af3`、Plan `cb4d309c50fdc540ffa5db6404a18fd2f23ec689`、Checklist `6220b2d5f9003c52f20a29db30d6806f230bb017`、Tasks `025ede97eb90b63892dfb1008ea16bc2540a8bcc`。T1801–T1822、FR-001–042、AS-001–037、NS-01–18 原语义与门禁仍适用；本次只分离其剩余可实施的技术投影。
- [#340](https://github.com/pyxm1618/xiaoshuyin/pull/340) merge `0eb3d859d02e66926be0d154498df6f78e200e2a`；冻结 Spec `150e1d5051daabe914afdca2c5bfd3c735cf1140`、Plan `bd53cb112c68c464f8e44c3e9ee8cf3883d81029`、Checklist `02f9f4d46746a00c0530c072ae494f5274339aa7`、Tasks `be9d846789969c359748343b6c884e86ea82cfdc`。[Owner 原专项决定](https://github.com/pyxm1618/xiaoshuyin/pull/340#issuecomment-7360232349) 限 T1823–T1825。该历史签发不覆盖本后继。
- [#346](https://github.com/pyxm1618/xiaoshuyin/pull/346) merge 同本轮 Main，受审 Head `a5761836a76d768f1854612ab3f6d8fe77908300`、Tree `c90b801733a9141a4fbac4c2a19605201cba4a53`，[Audit 2 FINAL PASS](https://github.com/pyxm1618/xiaoshuyin/pull/346#issuecomment-7400581616) 限 S18-O01–05；[合入 Main CI](https://github.com/pyxm1618/xiaoshuyin/actions/runs/47263044898) 与 [Spec Governance](https://github.com/pyxm1618/xiaoshuyin/actions/runs/47263044949) 的六个 job 均成功。继承结构交付，不重跑原审计；任务 provenance 与实际技术完成分开。
- 当前 018 合同 `packages/contracts/src/professional-retrieval-gold.ts` Blob `bd6da6bbd591faeab0ce6cd74176f53859f85f02`：四份严格 Zod schema、canonicalJsonV1/SHA-256、跨文件 hash/identity/approval 结构、正例逐条 label_rationale、017 三轴/角色/快照资格、RESOLVED/UNRESOLVED、正负互斥。现有 `validateGoldDataset` 仅接受 SYNTHETIC，最高 STRUCTURE_ONLY/UNAVAILABLE。CLI `scripts/validate-professional-retrieval-gold.mjs` Blob `975816bc78614da2cf9b432448e13be77d43a334`：真实本地 Git 精确 OID、普通文件及对象类型、无 replace refs/网络/工作区回退、先核合成 manifest；只读 synthetic/validator-self-test 路径。继续复用，不能将原入口泛化成可误报正式批准的入口。
- 当前 017 `packages/domain/src/professional-knowledge.ts` Blob `4dc72da639a3a2819e4bb17dcd834b0963887a30`、repository Blob `08ff3f1504d4956dca0eb104f610f75ae82398ae`、service Blob `611c20dae14d1b65c7f502d5b1cb28c5910fc0e7`、consumption Blob `b019d9459187e566be0de21be9c829957f17df09` 提供 Knowledge 精确版本/sourceSetHash/三轴、Staff/qualification/approval 及现有消费控制。其 ProfessionalApprovalProvider/Proof 绑定 Knowledge，不能冒充 Gold 审批。Scene binding `10d9d3f7427e21288270bcbc248896684065f5af` 的 DIGITAL_USE/v1 真实 refs 为空；默认生产批准/资格 provider UNAVAILABLE。不得改 017 或其 Scene/Staff/权限所有权。真实材料沿 [D6 intake](../phase5-d6-real-external-authority-content/contracts/real-authority-intake.md) 与 [#268](https://github.com/pyxm1618/xiaoshuyin/pull/268#issuecomment-7336920455)；不另立素材接收流程。
- 027 精确冻结 Spec `b63646f1ce9e113924a56bcf6b057638a918bcab`、Plan `97f7043a31083c5ac3aa97a32536a2ba415d4615`、Checklist `b8fa4151ff1f0e925e1b509e124d02424aaa9461`、Tasks `9e879c290bef2cdcb08bad96cb95e58cdbe84df5`。C01/C02/C06、FR-002/005/010/011、T2705/06 要求实际 018 owner reader/validator、精确完整输入及当前权威重核。已合入 [#304 Group A](https://github.com/pyxm1618/xiaoshuyin/pull/304#issuecomment-7345099379)；实际 `tests/helpers/professional-retrieval-evaluation/metrics.ts` 和 `observations.ts` 为 SYNTHETIC_MECHANICS（非真实 Gold 解析器）；无 Group B 实际 Gold consumer。T2705 的历史“018 absent”应由后续实际 reader/validator 证据更新，而非将 #346 视作已经满足。027 不得重复定义 Gold schema、当前性或标签。

## Scope / Requirements

一批有界技术交付：复用同一个 018 合同与本地 Git 工件族，补全以下七项；只读、确定性、离线；真实 release/authority 的正向证据不得由夹具替代。不是七个实施阶段。未列明的产品行为一律不扩张。

**S18-R01 — 正式工件精确读取及结构解析。**（历史 FR-001–007/030/034、AS-021–023/028，T1802–1806/1810/1812/1817）
- 继续以历史 Plan §5 的 `eval/professional-retrieval/releases/<dataset_version>/{manifest.json,corpus-manifest.json,cases.json,review-bindings.json}` 为唯一正式 JSON 工件族；不建第二种 Gold 格式。提供实际 018 所有的可复用读取/校验入口，而非仅打印摘要的独立脚本。固定完整 commit OID、精确 dataset_version 及预期 manifest/corpus/hash 身份；读回四文件的原始 blob 及精确语义身份，沿用既有 canonicalJsonV1 与哈希交叉校验。保留历史合成专用目录与既有入口的限制及输出；正式与合成入口必须严格隔离。
- 正式 release manifest 仅接受历史 release cut 的 RELEASED，包含有效 release 时间；不得把 RETIRED 或当前性变化写回历史 release。严格区分正式候选形状与显式 SYNTHETIC 测试工件。正式路径的任何合成标记均不能成为正式输入；删除标记、移动目录、重算摘要或伪造 release 字段亦不能凭结构获得真实权威。明确版本/locale、完整 case inventory、corpus version/hash、正负项、理由、上下文和精确审批引用。RESOLVED 但既无正例又未声明 expected_empty 的形状不能作为完整正式判断；UNKNOWN 不可强制归为非相关/空。
- 拒绝短 SHA、tag/ref、latest/current、路径逃逸、缺件、非普通文件及对象、重复或歧义身份、外部或浮动引用；拒绝解析歧义（含重复 JSON 键导致的不同解释），不以重新构造后的标签哈希替换 owner 工件摘要。无需工作区状态，不触网。不存在或无法解析即明确失败；读到历史有效结构不代表当前有效。

**S18-R02 — 当前来源与真实专业权威解析边界。**（FR-003/004/022/023/034/036/040，AS-018/019/029–032，T1804/1808/1810/1812/1819）
- 通过实际所有者的只读决定/可验证快照，逐一核对确切 Knowledge ID + semanticVersion、contentHash、sourceSetHash、状态/时间/资格、Scene/package 精确绑定、来源版本/hash/locator、hard-filter authority_refs 与 requirement_refs 的可追踪存在性；负例故意不合资格不等于引用可以不存在或冒充正例。只消费现有 017/Scene/Staff/Policy 等 owner，禁止复制规则或从 Gold 标签反推 eligibility。正例沿既有 PUBLISHED/CURRENT/VALID + PRODUCTION_MEMBER + snapshot eligibility 合取。
- Gold 专业审批必须由真实适用的 Professional Authority 针对本 Gold artifact 解析并重新核验：Staff assignment、PROFESSIONAL_REVIEW、reviewer、当前 qualification 与规范 scope、确切 approval/proof/effective/published ref、完整 dataset/case/corpus/content/source/scope/hash 绑定、有效期间、撤回/撤销状态及隐私 attestation。结构内 binding_id、approval_status、签发日期和其他引用只是待核对数据，不是权威证据。沿用既有哈希关系，实际权威必须绑定完整批准语义，不引入自引用哈希循环。Knowledge-only proof 不可当 Gold proof。错误或过期、不同范围、不可解析、超时、UNKNOWN、撤销、provider 不可用一律不能产生当前资格。
- 可独立实现 Gold 专属、只读、最小验证输入与输出合同、默认 fail-closed 组合以及机械一致性/负例验证；不建新的 reviewer/qualification/approval 系统，不模拟真实专业审批，不改变 017 provider 的权限范围。实际 Gold 范围的 sanctioned owner composition/真实批准记录缺失时明确 UNAVAILABLE/BLOCKED；不能通过公开通用布尔标记或任意调用者声称的“权威”将测试快照变成正式结果。真实权威的可验证接入、时效/撤销保证是正式正向验收的先决条件。

**S18-R03 — 当前性、影响与复核语义。**（FR-024–026/037–042，AS-016/017/033–037，T1809/1818）
- 按原 Plan §7/11 读取同一工件族的 append-only retirement 与 revalidation records（历史 `retirements/<dataset_version>.json`、`revalidations/<dataset_version>/<event_id>.json`）；定义严格、版本/hash/依赖/证据/决定绑定的记录合同，验证唯一、确定顺序、前序关系、事件重复或冲突、适用版本及证据一致性。当前 lifecycle/review_state/validity 分离；RELEASED+NEEDS_REVIEW、INVALID、RETIRED 均不可作当前证据，历史 release 仍可审计。
- 实际影响通过精确已绑定依赖（Knowledge 版本/内容/来源、package、Policy、Professional approval/资格/Staff 等）确定受影响 release/case；不能用整个仓库任意变动替代依赖影响，不能把缺失事实推成无影响。变更相关时先 NEEDS_REVIEW；无实质影响且有真实适用复核证据才恢复 CURRENT/VALID；实质影响必须新版本、重新专业签发；永久失效的精确对象 INVALID；仅正式 owner 有意撤回可 RETIRED。无关变动不污染其他 case。若任何必需 case 或完整 corpus/approval 当前性失效，整个 release 不得用于完整正式比较；保留具体受影响清单，不把局部成功误报为完整成功。
- 当前验证必须有可验证、同范围/环境且当前的可信 release-history/authority 观察基线，区分原 release commit 与当前观察身份；不能任取旧 commit、过期快照或漏掉事件的历史前缀冒充当前。验证历史连续性/完整性和当前证据，来源未建立则不可判 CURRENT。可离线复用已物化的权威输入；对真实 dispatch/use 之前的重新验证由消费线执行，不能承诺尚不存在的原子撤销协调，也不能说已发出的数据被收回。

**S18-R04 — 不可变发布历史与后继。**（FR-024–026/031/039/042，AS-016/017/028/033–037，T1809/1817/1818）
- 给定精确可信的发布历史与当前观察锚，核查真实 Git lineage、旧发布目录的完整文件集合及已冻结 blob/内容哈希；拒绝覆盖、删除、重命名/重加掩盖旧身份、事件篡改、缺失历史或非可证明连续历史。仅比较两个最终相同 tree 不足以证明中间没有修改。原 release bytes 与历史评测身份不可变，retirement/revalidation 只追加，不写回原 release；校验范围限 018 canonical history，不做通用 Git 审计平台。
- 后继版本须为独立精确新版本、已存在的准确前驱及其不可变身份、无自指/环/歧义，变更涉及的内容/依赖与新审批绑定可核对。无 material impact 的复核不得要求无谓新 release；有 material impact 不得通过旧审批、旧版改写或“latest”替代后继。机械验证可使用隔离 Git 夹具；真实后继发布仍需真实逐版审批及既有发布流程。此轮不创建发布写入 API/自动发布器/数据库，不提交真实 releases/retirements/revalidations 内容。

**S18-R05 — 隐私、来源引用和覆盖完整性。**（FR-007/008/013–021/027/030/034，AS-003–014/020–025，T1805/1807/1811/1812/1814/1819）
- 严格批准来源类别，拒绝真实家庭/儿童、私聊/客户导出、家庭/账号/人员/真实 Case 身份字段、已知 email/电话样式/秘密标记等。仅作必要的机械检查，不宣称完备 PII 识别；正式输入还须真实隐私 attestation 与来源使用权限。输出/错误证据不打印不必要的敏感原文。AI 草稿不等于批准；真实专业判断、标签、语义出处与 rubric 不能由 AI/fixture/代码生成。
- 检查所有正负引用、source/authority/requirement refs 和上下文可解析、精确绑定，验证标签/理由及已冻结覆盖维度与标签形状的机械一致性；引用解析不替代专业含义判断。完整初始 release 覆盖历史 Spec §12 的 18 维：直接中文专业术语、自然改写、短歧义、否定、排除/禁忌、年龄/发展、阶段、Scene、package/version、非 PUBLISHED、RETIRED、专业错误近似项、多 SUPPORTING、PRIMARY+SUPPORTING、真实预期为空、来源/引用、示例非普遍规则、Digital Use lexical/dense 区分。维度必须映射到实际 case ID、去重、完整可追踪；未知/空标注/仅声明无符合结构的维度不能算通过。不新增数量阈值、分布配额或质量分数；机械覆盖合格不等于真实代表性/专业正确性。

**S18-R06 — 027 真实 owner 消费合同。**（FR-018–021/031/032/034，AS-024–026/028，T1814/1815；027 C01/C02/C06、T2705/06）
- 018 唯一读取/验证入口提供稳定只读结果：原 release Git commit、当前观察身份、dataset name/version/manifest hash、corpus version/hash 与完整 member inventory（exact ID/version/content/source-set hash、角色/状态、Scene/package），完整 case IDs/hashes/query/context、resolved positives（PRIMARY=2、SUPPORTING=1）、forbidden exact refs/reasons/authority_refs、expected_empty、hard-filter expectations、全部维度到 case 的映射、review bindings hash/approval binding IDs/hashes及实际当前证据引用；同时返回生命周期/复核/有效性和明确的失败、缺失、受影响 case 及当前资格。保留历史身份与判断输入，不生成新的 case/label truth；交付可由消费者调用的 typed read/validate/project/revalidate 合同，而非仅文档或示例。
- 027 使用 exact inventory 冻结完整同组输入，所有路由复用同一 owner 身份；保留原序和规范、只读投影的确定性；不得借读取接口实现指标、路由执行、权限过滤或模型选择。消费端不能自设批准，也不能把 unknown/unjudged 身份当作非相关或 expected empty。
- 在 018 owner seam 内明确分离：原 STRUCTURE_ONLY/UNAVAILABLE；技术夹具/合同验证（只能证明技术机制）；真实候选读取但当前权威不可证/失效（无正式资格）；只有真实完整 release/current/valid、来源及当前审批均可证才允许正式消费。原因码应覆盖历史 T1810 的类别，已有 S18-O 错误码保持兼容或显式无损映射。测试路径、假 provider、输入标记、退出码 0 或填全字段永不授予 formal/production eligibility；不新增真实调用权限。两次相同可信输入+明确时间/观察身份产生同样判断；当前依赖变化时能重核，历史引用不改。
- 本轮目标是解除 027 T2705 的 **018 reader/validator 与可用 resolution seam** 工程缺口；T2706 可用实际合入 owner 接口完成获准的隔离技术集成、无效输入/权威/漂移阻断验证，不需要伪造真实 Gold approval。其 per-route T2705 正向准入、candidate trace/环境/权限/路径、Promptfoo 等原门禁继续由 027/024–026 负责；若真实 owner resolution 仍不可用，仅允许该 task 已准入的负例/技术范围，不宣称整个 T2705/06 PASS。T2707 正式真实 Gold 比较与生产选择仍 BLOCKED，且有独立批准 rubric/threshold、运行用途/egress 等门禁。

**S18-R07 — 有界验证与负范围保护。**（FR-028–035、NS-01–18，T1810/1813/1816–1822）
- 将上述机械验收放在同批 018 技术交付内：非空、可判定的 RED/GREEN、真实临时 Git 历史、纯输入与重算全部哈希反例、不可变历史/影响/隐私/引用/覆盖/当前性/消费边界；旧 #346 32 个定向测试及原合同语义必须保留，不为通过改坏旧预期。补历史 T1816 的有界 scope guard（确切路径/依赖拒绝；不重建全局治理），按历史 FR/AS/NS 与新 requirement 逐项映射可执行证据。
- 仅合成/非个人技术夹具，显式 SYNTHETIC 隔离；可在临时仓库构造正式布局的拒绝反例以及共用解析/历史核心的隔离技术正例，但不得生成真正 RELEASED Gold 正例或伪造专业签发。不允许无标记的“仿真正式发布”作为通过证据。真实正式正向验收未发生则登记 BLOCKED/NOT VERIFIED。正式六项 CI 与独立 Audit 2 对精确候选；Owner 合入、Main 验后、技术交付、任务 provenance、真实生产批准分别记录。

## Acceptance Scenarios / Evidence

| ID | 独立可实现的技术验收（全部以隔离技术输入，不是实际批准） | 必须等待的真实正向验收 |
| --- | --- | --- |
| S18-RA01 (R01) | 实际 Git 固定读回四文件及全 inventory，重复确定；错误 commit/对象/路径/重复 JSON 键/身份/摘要/合成搬迁或去标拒绝或保持无权威；旧合成入口维持不变。 | 真正正式 release 四文件及真实身份读取。 |
| S18-RA02 (R02) | 对缺失/错误 ref、来源 hash、scope、角色、批准绑定、资格、Staff、撤回/过期、provider 不可用逐类精确否决；默认无批准，测试输入永不获正式资格。 | 真实 Knowledge/package/source、Gold 审批 owner 同环境回读、有效的逐版签发及隐私证明。 |
| S18-RA03 (R03) | 当前观察与历史分离；有关/无关、无影响复核/实质变化/永久失效/主动退役、缺失事件/冲突/过期输入等有界状态与具体影响矩阵；无真实证据不能恢复 CURRENT。 | 真实当前 owner 证据、实际复核/撤销/适用性/当前性保证。 |
| S18-RA04 (R04) | 真实临时 Git 历史的新增后继、旧目录和事件保持、修改/删重加/改名/错误前驱/环/缺历史/中间篡改拒绝；不将夹具当正式发布。 | 真实 release/retirement/revalidation 或新版本批准、真实完整可信发布历史。 |
| S18-RA05 (R05) | 已知隐私/来源/引用违规、缺失覆盖、空声明/矛盾、未知维度与标签反例；18 维 mechanical mapping 非空且语义字段可检查。 | 真实专业素材及实际逐 case 专业标签、代表性、来源及 privacy/use attestation。 |
| S18-RA06 (R06) | 通过实际 owner 公开接口读取技术输入的完整精确 inventory，消费者无法误接合成/无权威/不匹配或陈旧身份为正式运行；重核受影响/无关依赖，保留历史。 | 真实 018 release/current approval 和 027 自身逐路由技术、权限、真实 Gold/rubric/资源运行。 |
| S18-RA07 (R07) | 现有结构回归、补充负范围测试、完整 FR/AS/NS 证据矩阵、必要正式 CI/Audit 2；分离技术与正式状态。 | 历史全量真实验收与 T1801–T1822 完整关闭证据，不能从本段测试推出。 |

## Clarify / 历史继承边界

- C18-R01：T1823–T1825 已有技术证据，直接复用，不重复规划或开展 Audit 2；仅对本次变更涉及的兼容行为做必要回归。原 #340/#346 四 Blob 和审计通过 Git 历史/精确引用保留。
- C18-R02：历史 T1802 格式发现、T1803–1807 结构/身份/标签与 T1810/1812/1813/1817 的已实现子集由 #346 继承；未完成的正式读取、真实解析合同、隐私/来源、当前状态/历史记录、coverage 与只读投影进入 S18-R01–06。T1808–1809、T1811、T1814–1815、T1816、T1818–1822 的机械部分进入 R02–07。真实资料/批准/发布/实际 current resolver、真实覆盖/专业代表性、全量最终验收仍属历史任务，不把任何 T1801–T1822 勾为完成。T1826 起使用新任务 ID，由计划 AI 2 拆分验收责任但不拆多个开发批次。T1820 的完整历史矩阵可继承已经证实的结构行，新增项注明 TECHNICAL/EXTERNAL BLOCKED；不得把未实际执行的真实项登记 PASS。
- C18-R03：结构与技术正例只证明机制，真实专业判断按 #341 首先复用 Owner 的咨询师原稿及适用已定规则。仅具体批准需求/验收必要且无法从原稿与规则支撑时才登记具体素材缺项；当前缺实际逐版批准、Gold 标签及代表性、真实 Scene corpus、Gold scope authority/发布，不推断原稿本身缺失或重新索取资质证明。真实专业发布、合法用途和授权是独立门禁，不归为素材缺项。
- C18-R04：不创建通用 Eval、Promptfoo/模型/候选执行、不增加 DB/迁移、CMS、RBAC、发布 API、通用事件系统；不修改 016/017/024/025/026/027、Docs、生产 Scene/权限/审批、共享 barrel、构建依赖和现有治理规则。真实 egress/授权/运行仍归相关 owner。没有真实资料也可有条件完成本段技术；不意味着真实 RELEASE、完整 Slice 18 或 027 全部完成。
- C18-R05：原 T1801 的 16 个谓词及 STOP 包括 schema、validator、tests；#340 专项已用尽，不能将 #346 或本轮 Spec Freeze 解作新的生效决定。规划现在可继续。本后继仅拟请 Owner 在计划 AI 2 完成 Audit 1/Planning Freeze 后，在同一实际 PR 中精确签发 S18-R01–07、新任务 IDs、历史及本后继四规划 Blob、实际路径和允许的隔离测试；仅有限技术机制不必等待 T1801 的真实 corpus/reviewer/approval 正向条件。其他适用技术、治理及上游合同谓词仍需 read-only preflight；任何未获签发的范围、真实权威接入/真实发布/历史全量任务继续受 T1801 原门禁。若未签发，禁止实现；专项批准不等同另行开发授权。

## Ownership / Delivery

现有 .specify/implementation-ownership.json Blob `76a75edcfc986e1da1525fd6f47f00afa30a5dfd` 的唯一 EXACT `professional-retrieval-gold-contract-018` 已实际合入。最小优先方案：在已有 `packages/contracts/src/professional-retrieval-gold.ts` 复用/扩展纯合同与只读 projection/验证，在已有 `scripts/validate-professional-retrieval-gold.mjs` 复用固定读取并提供可复用离线入口，沿已存在 scripts/tests 固定豁免分类安排必要 018 定向测试/有限 scope guard；具体路径和 change binding 由计划 AI 2 审查冻结，不预授任何新的路径。临时 Git 夹具非 repo tracked production artifact。当前根 `eval/` 未分类，仅定义/读取约定，不在主仓提交真实或合成发布记录；实际后续工件写入须取得确切归属与真实发布准入，不能假借 scripts/tests 豁免。若以现有 EXACT + 有限豁免路径实现全部 scope，采用 #330 Mode A 同一规划/实施 PR；若实际必须新增未授予生产路径，计划 AI 2 明确 EXACT 准入、必要原因和 Mode B，规划+有限 Ownership PR 1 后同批实施 PR 2，不为登记额外开 PR。不得擅改所有权或将真实批准/发布混入技术实施。

计划 AI 2 下一步仅就 S18-R01–07 做 Plan/Checklist/Tasks/Analyze/Audit 1/Planning Freeze，精确核查真实 owner seam、可复用 API 形态、路径、覆盖/拒绝原因矩阵、018→027 交接及保留外部门禁；不重做 #340，不伪造证据。随后按 C18-R05 请求 Owner 专项生效和独立开发授权。待技术实际合入、Main 六项通过和独立 Audit 2 后向 027 交付准确 reader/validator 接口、支持的负例/技术验收及真实依赖清单。当前仅计划阶段，不声称开发、交付、CI 或正式消费验收已完成。
