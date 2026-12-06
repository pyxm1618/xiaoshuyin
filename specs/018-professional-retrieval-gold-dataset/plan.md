# Slice 18 · 离线结构机制规划候选

> 当前工作基线为 Main 25d7c753933861bf37f06c15ace2fea7d3a43aee。待独立 Audit 1 和冻结。

## Upstream Traceability

Scope 为本目录 [Spec](spec.md) S18-O01–05。历史冻结 575495386d52f58a690155f103107ae0afa9bd6d 四份 Blob 依次为 spec 1d18fa97a29b3a26d3ff9b0da8dbaf4007649af3、plan cb4d309c50fdc540ffa5db6404a18fd2f23ec689、checklist 6220b2d5f9003c52f20a29db30d6806f230bb017、tasks 025ede97eb90b63892dfb1008ea16bc2540a8bcc。沿用历史 Plan §§5–7、11–12 的 JSON 和身份约定，仅实现结构子集。017 当前 Spec Blob 为 a4603885e5f54365e926a4705262c170a7ee47bd。当前 Authority 快照 9b3766c615e793cc244b06c8486a26471ee4b807。

## Constitution Check

- 使用现有 Node、Bun、Zod 与 Vitest。保持四 Authority、017 及历史 018 冻结 refs 原样。Slice 18 是唯一 Gold 工件所有者。
- 复用 017 已公布的版本与状态语义，通过合成元数据验证结构。017 的真实 resolver、RLS 与专业审批服务保持原边界，未来真实 owner 消费另行准入。
- 历史 T1801 继续封锁全部实现，包括此次拟单独准入的离线 schema、固定读取、校验和测试。Owner 当前批准覆盖规划。后继只有在专门的生效决定、正式路径生效和单独实施授权均满足后才可执行，任一未核实时执行原停线。

## Implementation and paths

| 路径 | 拟定用途 | 主线归属 |
| --- | --- | --- |
| `packages/contracts/src/professional-retrieval-gold.ts` | 严格 Zod schema、纯结构交叉验证和规范哈希，脚本与测试从该文件直接 import | 未授予 018。Mode B PR 1 先新增唯一 EXACT FEATURE 规则 `professional-retrieval-gold-contract-018`，feature `018-professional-retrieval-gold-dataset`。 |
| `scripts/validate-professional-retrieval-gold.mjs` | Bun 入口，读固定 Git 提交的四个文件并调用结构检查；仓库、提交和版本由调用者显式输入 | Change Governance 固定 scripts 豁免；仍受本候选有限路径审查。 |
| `tests/eval/professional-retrieval-gold-contract.test.ts` | 纯结构与哈希正反测试 | 固定 tests 豁免。 |
| `tests/eval/professional-retrieval-gold-validator.test.ts` | 真实本地 Git 读取、失败路径和输出状态测试，在临时仓库自行生成合成输入 | 固定 tests 豁免。 |
| `.specify/change-bindings/018-professional-retrieval-gold-structure.json` | PR 2 对唯一产品路径的精确 FEATURE_IMPLEMENTATION 绑定 | PR 1 先使 feature spec 与 ownership 生效，PR 2 方可引用。 |

不改 contracts barrel、构建或依赖配置、根 package/lock、生产代码接线或 `eval/` 当前仓库树。历史布局的 `eval/professional-retrieval/synthetic/validator-self-test/<dataset_version>/` 仅出现在测试临时 Git 树和此读取约定。通过固定位置和合成夹具验证读取约束，位置本身不证明资料来源。真实 `eval/` 工件须由后续规划独立解决路径治理。当前 Change Governance 的 FEATURE_IMPLEMENTATION 不能吸收这个未分类根目录。

### Contract boundary

- 四文件名沿用历史 Plan，`manifest.json`、`corpus-manifest.json`、`cases.json`、`review-bindings.json`。schema 沿用原计划核心字段与有限词汇。这个有界合成工件的 `manifest.json` 须带精确字面量 `fixture_kind: "SYNTHETIC"`，纳入 `manifest_hash` 并通过既有摘要关系绑定整组四文件。该字段只用于物理隔离的合成输入。017 精确引用增加来源摘要和分立知识状态，保留现行语义版本及 Scene 包 identity。保留历史 Gold 的独立 lifecycle 和 review/validity 字段。正例成员必须同时满足 `PUBLISHED/CURRENT/VALID`、`fixture_role=PRODUCTION_MEMBER` 和 `production_eligible_at_snapshot=true`，`NEGATIVE_FILTER_FIXTURE` 不进入正例。标签只编码 `RESOLVED/UNRESOLVED`，UNKNOWN 是未解析语义。仅当标签 RESOLVED 且正例列表为空时允许 `expected_empty=true`；拟发布形状的 case 要求 RESOLVED。
- 哈希按历史 canonicalJsonV1，以 UTF-8、递归排序对象键、保留数组顺序、排除相应自哈希、SHA-256 小写 `sha256:<hex>`。检查 manifest 到 corpus、case、review bindings 的版本/摘要，case 精确引用按 ID/语义版本解析到唯一成员，成员的内容/来源摘要纳入 corpus 哈希。审批结构引用与现有工件及版本摘要相关联。哈希结构字段不验证来自真实源。
- 本地读取解析完整 commit OID 并确认对象类型为 commit，不解引用可变 refs。dataset_version 允许单一安全路径段（字母数字开头，后续只含字母数字、点、下划线和连字符），保留精确匹配，忽略大小写拒绝 latest/current。只读取 OID 下预定相对路径的普通 blob。关闭 replace refs 和惰性对象抓取；缺少本地对象即失败。使用固定参数数组调用 Git，避免解释输入。读取器先读取预定路径上的 manifest 并检查合成标记，缺失或错误时在加载其余文件前给出 `STRUCTURE_INVALID`。纯结构入口也通过 schema 强制同一字面量，摘要重算不得绕过标记验证。读取结果保留提交 OID、版本和四组摘要。
- CLI 的结构成功输出只含 `STRUCTURE_ONLY`、`UNAVAILABLE` 和上述身份摘要，退出码 0 表示结构检查通过。结构失败输出 `STRUCTURE_INVALID` 与确定错误类别，退出非 0，避免打印输入正文。未知状态不得向成功收敛。

## Verification Plan

| 验收 | 执行及观察 |
| --- | --- |
| V01 · S18-A01、A02、A04、A05 | `bun run test --run tests/eval/professional-retrieval-gold-contract.test.ts`。覆盖纯结构、规范哈希、版本身份、分立状态、显式排除、来源/审批绑定、重复和矛盾。分别重算全部摘要，仍要拒绝缺标、错标、状态均合格但角色为 NEGATIVE_FILTER_FIXTURE 的正例、快照资格为 false 的正例、序列化 UNKNOWN，以及 UNRESOLVED 或正例列表非空且 expected_empty=true。 |
| V02 · S18-A01–03 | `bun run test --run tests/eval/professional-retrieval-gold-validator.test.ts`。临时仓库保存两个提交与未提交覆盖，验证固定读回、同输入同结果、恶意路径与错误对象、缺件和无权威结果。提交两组分别缺标和错标且重算摘要的夹具，读取器须在取其余文件前拒绝。真实 Git 执行，合成工件。 |
| V03 · S18-A02、A05 | 用 PR 1 的生效决定核对准确旧、新四 Blob、边界、任务 ID、唯一 EXACT 产品路径及独立 Audit 1。回读 PR 1 正式检查、合入提交和 Main 六项检查、已生效归属与 Owner 专项实施授权。精确 diff 只出现上述路径，检查无 DB、服务、真实文件、生产链路、构建或 Authority 差异；`bun run typecheck`、`bun run guard:static`。 |
| V04 · S18-A01–05 | 交付时运行 Spec Governance、实际 Base/Head 的 Change Governance、要求的六项正式 CI；回读 exact candidate、测试及合成身份。再交独立 Audit 2，Owner merge 后回读 Main。 |

所有实现测试均在后续授权后才执行。完成登记以经合入实际路径、exact head、当前 VERIFY 和正式证据为准。

### Mode B sequence

1. 规划候选在 018 原目录承载。独立审计查 Scope、历史 refs、017 语义、四份工件和真实未决条件。在 PR 1 上记录 Specify、Clarify、Spec Freeze、Plan、Checklist、Tasks、Analyze、Audit 1 和 Planning Freeze。
2. Audit 1 与冻结完成后，由 Owner 在 PR 1 独立签发或拒绝后继生效决定。签发记录绑定旧、新 Spec/Plan/Checklist/Tasks 四个 Blob，限 S18-O01–05、T1823–T1825、唯一拟授予产品路径 `packages/contracts/src/professional-retrieval-gold.ts` 和表内辅助路径。记录明确原 T1801–T1822、原真实范围及 027 继续适用原门禁。归档位置为 PR 1 的独立 Owner 评论或审阅记录，标题为“018 离线结构后继生效决定”，在本候选 [Checklist](checklist.md) 保留未签发状态，PR 1 未建立前无正式记录。
3. 专项决定记录后，按 Mode B 以四份规划和唯一 EXACT 归属作为 PR 1 的全差异。协调人核对实际 Main、待审 Head 和六项正式 CI，由 Owner 合入并回读主线六项检查、受审 Blob 和规则生效。独立的决定和实际归属同时有效后，Owner 另行授予该段的实施权限，再由 PR 2 提交有限代码、测试和唯一 change binding。先写有针对性的结构失败测试，后验证正确读回。独立 Audit 2、正式检查和 Owner 合并按现行治理。PR 1 合入或一般开发授权都不能代替专项生效决定。
4. 真实材料沿 #268 收集并按 T1801 重核。正式 018 RELEASE、027、专业质量和生产状态由其原有阶段门禁决定。


---

# Slice 18 · S18-R01–07 剩余技术机制后继 Plan（规划候选，未冻结）

本段继承上文原字节及 #340/#346 结构段的实际交付。上文历史状态、旧 Mode B 和 T1823–T1825 任务记载仅指已经交付的结构段，不作为本段实施许可。唯一入口 PR #348；Phase 3；本段仅规划，所有新实施任务未授权。以本段完成后实际的精确四 Blob、真实治理验证和 Audit 1 为冻结依据。

## R-Plan §1 · Upstream Traceability / 基线与约束

- 需求唯一后继 Spec bbfab6863f7873cd06b0d36263642f3746364af3（S18-R01–07 / S18-RA01–07 / C18-R01–05）；基线 Main 11f31cdab2c5f8873d663a777db4a6d022a38a5f；起始 Head dd46e0a3e70611da8c9c3a7af5caef262cb59151；原 Spec 150e1d5051daabe914afdca2c5bfd3c735cf1140 原字节为前缀。
- 历史冻结 575495386d52f58a690155f103107ae0afa9bd6d：Spec 1d18fa97a29b3a26d3ff9b0da8dbaf4007649af3、Plan cb4d309c50fdc540ffa5db6404a18fd2f23ec689、Checklist 6220b2d5f9003c52f20a29db30d6806f230bb017、Tasks 025ede97eb90b63892dfb1008ea16bc2540a8bcc；保留 T1801–T1822。
- #340 merge 0eb3d859d02e66926be0d154498df6f78e200e2a：四 Blob 150e1d5051daabe914afdca2c5bfd3c735cf1140 / bd53cb112c68c464f8e44c3e9ee8cf3883d81029 / 02f9f4d46746a00c0530c072ae494f5274339aa7 / be9d846789969c359748343b6c884e86ea82cfdc；#346 merge 同 Main，受审 Head a5761836a76d768f1854612ab3f6d8fe77908300；结构合同/CLI Blobs bd6da6bbd591faeab0ce6cd74176f53859f85f02 / 975816bc78614da2cf9b432448e13be77d43a334。继承该范围的独立审计和 CI，不重做 T1823–T1825，不打勾历史任务。
- 四 Authority：总产品 97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29；总体技术 f2e1589e3f87d1970f5ce342887fc7d3bf95dee4；V1 产品 139cbe39153fcc5303b46a9d0f2b77e37a547030；V1 技术 f84ed89710bf040500f520e5b6e82362c2cd5a26。适用 Professional Authority / Reviewer / Legal Authority，V1-C22/C34、V1-X01；架构 §§11.1–11.5、19A.2；技术 §§13.1–13.2、28.10、32.6、32.10、38 Phase 3、40。原稿按 AGENTS.md 59eded2a82db4d046b329f7d07044b24dbc40510 和 #341；仅登记真实必要的具体专业判断缺项，不追问已经确认的作者资质。#330/.specify/README.md 81dd80d8e7c216cf15927ce06ddab957f629d509 规定同 PR 的规划、审计、阶段记录、Owner 授权。
- 017 与 027 的精确 refs 以冻结 Spec 的当前基线为准；不得改变其 owner、消费权限、指标或代码。先读当前实际 owner，再使用其合同。下文所称技术成功不等于正式 Gold、真实 corpus 或真实评测通过。

## R-Plan §2 · Constitution Check / Mode A 与唯一批次

采用 Mode A 候选。实际 Main registry 76a75edcfc986e1da1525fd6f47f00afa30a5dfd 已有唯一 EXACT professional-retrieval-gold-contract-018；Change Governance f245e4a800a58a3981505196c02d99f53cabee2a 的 scripts/、tests/、specs/ 固定分类允许离线工具与测试，不将 server/domain/RAG 运行时藏入豁免路径。现有 contracts 是 Zod/crypto 纯合同，现有脚本已是 Git 读取 owner；将 IO/历史遍历留给脚本、纯 schema/验证/投影/状态演算留给合同。用直接导入的类型声明连接现有 MJS 入口，无需改 package barrel、tsconfig、lock 或工作区依赖；027 的消费者是离线 Eval，不是生产 HTTP 服务。若实际验证表明必须新增未授予的生产路径，STOP，仅按 Spec 的 Mode B 重新裁定具体 EXACT 准入，不把逻辑塞进 contracts 或扩大 scripts 豁免。当前不申请新 Ownership。

| 精确路径 | 本批目的 |
| --- | --- |
| packages/contracts/src/professional-retrieval-gold.ts | 已有 EXACT；纯 schema、规范 hash、严格解析、精确验证、owner evidence 合同、事件/影响、覆盖、投影类型与纯函数 |
| scripts/validate-professional-retrieval-gold.mjs | 现有离线 Git CLI；抽出可直接 import 的固定读取、有限历史遍历和 owner 入口；保留原 CLI 行为 |
| scripts/validate-professional-retrieval-gold.d.mts | 仅为同一 MJS 入口提供直接 import 的类型声明，类型引用现有 contracts，非第二个实现 |
| scripts/check-slice18-scope.mjs | 历史 T1816 所需的有限 diff/path/dependency guard；不替换仓库治理 |
| tests/eval/professional-retrieval-gold-contract.test.ts | 保留 #346 既有结构断言，新增严格正式候选及兼容反例 |
| tests/eval/professional-retrieval-gold-validator.test.ts | 保留原 CLI Git 测试，新增固定读取与解析歧义反例 |
| tests/eval/professional-retrieval-gold-lifecycle.test.ts | 临时真实 Git 历史及状态、事件、后继、影响 |
| tests/eval/professional-retrieval-gold-privacy.test.ts | 禁止来源、已知标识、输出最小化、外部隐私证明 |
| tests/eval/professional-retrieval-gold-reference.test.ts | 精确引用、真实 owner 边界、证明绑定与 coverage |
| tests/eval/professional-retrieval-gold-scope.test.ts | 有界 scope guard 的非空正反证据 |
| tests/eval/professional-retrieval-gold-consumer.test.ts | 直接调用 owner 入口、typed projection/revalidation、消费边界 |
| tests/eval/professional-retrieval-gold-fixtures.ts | 仅显式 SYNTHETIC 临时 Git 技术夹具与重算工具；不得充当正式批准 |
| tests/evidence/professional-retrieval-gold-technical.json | 后续真实执行后记录有限脱敏测试、历史矩阵证据、命令、结果及真实未验项；不提交假证据 |
| .specify/change-bindings/018-remaining-gold-technical-mechanisms.json | 实施时新增一个 FEATURE_IMPLEMENTATION 精确 binding，唯一 implementationPaths 为已拥有的 contracts 文件；#346 binding 不改 |

规划差异仅现有四工件；本次规划不写上述实施路径。实施候选相对实际基线允许四规划工件及表内精确路径，禁止其他变化（尤其 Docs、其他 Slice、治理校验器、registry、CI、barrel、依赖、生产 API、DB、eval/）。原 eval/professional-retrieval 仅是临时仓库读取布局，实际发布内容需另行真实发布准入。T1826–T1833 一次 Owner 授权后的同批实施交付；工程顺序/测试责任不是多个 PR 或开发批次。

## R-Plan §3 · 固定读取、严格解析及结构复用（R01）

API 形态（名称为本候选拟冻结合同，实际类型由 contracts 单一定义）：
- readGoldRelease(request: GoldReleaseReadRequest): GoldReadResult；显式 repo、完整 releaseCommitOid、datasetName、datasetVersion、manifestHash、corpusManifestVersion、corpusManifestHash。正式路径仅 releases/<version> 下原四文件；精确 commit type 与 OID、每文件实际 blob OID、原始字节及 canonical semantic hash 双身份。公开入口不接收任意 artifact path 或 ref 别名。
- validateFormalGoldCandidate（纯函数）：严格 parse/cross-validate，输出 candidate shape 或失败，绝不声称当前批准。保留 validateGoldDataset 的 SYNTHETIC-only 原返回及错误码；共用内部严格 schema/core/hash，不使旧入口接受正式 shape，不让新入口接受 synthetic manifest。
- readSyntheticGoldForTechnicalTest：显式 SYNTHETIC 专用目录/身份，返回 STRUCTURE_ONLY 或 TECHNICAL_ONLY；仅在临时仓库。既有 CLI 三个参数、输出 JSON 单行、原退出码及先验 fixture_kind 后读其他文件保持兼容，import 无 stdout/process.exit 等副作用。新 callable 不是必须启动子进程解析 CLI 的包装。

沿用历史 Plan §5–6 四 JSON 文件和现有字段语义。正式支持 schema_version "1"（现有 fixture 用值；其他未知版本拒绝），严格对象与密集数组、严格 UTF-8、JSON 语法及重复 key 检查（包括转义后等价 key、任意嵌套、原型特殊键、数值无法精确表示/非有限等歧义不得静默规范化）；不以 JSON.parse 已覆盖的对象检测重复，不用 regex 替代 JSON token 解析。严格解析原始字节后才用现有 canonicalJsonV1 及 hashGoldPayload；禁止事后重构 case/hash。保留 SHA256 现有格式、review_bindings_hash、professional_approval_binding_hash 聚合顺序、所有 case 哈希/成员来源摘要。正式 manifest 无 fixture_kind；该字段出现即拒绝。区分专业合成 query 的既有 allowed origin、NEGATIVE_FILTER_FIXTURE 与技术 fixture 标记，不能因词面 synthetic 错误拒绝合法专业 query，也不能用去标记获得真实权威。

正式形状限定 RELEASED release cut、合法 released_at 与 created_at/review/effective 的时序；历史 review/validity 不等于当前判定。完整 manifest case_ids/case_hashes 与 cases 一一对应，review bindings 无重复/遗漏/额外对象，完整 corpus inventory、version/locale、正负身份/source-set、理由及 label_state 严格一致。正式 RESOLVED 必须至少一正例或 explicit expected_empty（不是 UNKNOWN 或空默认）；正例三轴/role/snapshot eligibility 合取仍在，所有正负 exact refs 都要存在；负例可以故意不合资格，但不允许不存在/歧义。目录集合严格为四个普通 blob，拒绝多余文件、symlink、gitlink、模式/对象伪装及缺件。保留脚本隔离 GIT_*、replace refs/lazy fetch/transport、固定参数数组、UTF8 与 object type；额外拒绝损坏对象/OID 不符、shallow/graft 等不能证明历史的输入，工作树不影响读取。任何不可证明读取均失败，错误仅稳定类别与必要的安全身份。

## R-Plan §4 · 真正 owner resolution 与 trust boundary（R02/R05）

已有代码而非新 owner：
- packages/domain/src/professional-knowledge.ts 的 ProfessionalKnowledgeVersionSnapshot / ProfessionalKnowledgeSourceSnapshot / ProfessionalApprovalProof、validateProfessionalKnowledgeVersionContract、hashProfessionalKnowledgeContent/SourceSet/ApprovalBinding；精确 Knowledge id+semanticVersion、contentHash、sourceSetHash、来源 ref/version/hash/locator、scope、三轴、release/effective interval。实际 repository getProfessionalKnowledgeVersion 与 Staff 当前检查 resolveProfessionalReviewStaffAuthority；后者是 Knowledge 目标的 scoped SQL 权威，不作为 Gold 证明。
- apps/server/api/src/services/professional-knowledge.ts 的 readProfessionalApprovalProvider / readProfessionalQualificationProvider / resolveAndValidateKnowledgeApproval，默认 production provider UNAVAILABLE；professional-knowledge-consumption.ts 的 withVerifiedProfessionalKnowledgeConsumption 与 consumeProfessionalKnowledge 是 actor/family/case/purpose 专用控制（含当前 Staff、时间和二次核验），不能用虚构 family、admin/DB 直连或跨用途访问绕开。复用其 owner 语义和授权后的实际只读事实，不调用写入路径、不修改 017。
- packages/scenes/digital-use/professional-knowledge-binding.ts 的 resolveDigitalUseProfessionalKnowledgeBinding('v1') 及实际 registry 为 exact empty refs；Scene/package 是 Scene owner。Staff、Qualification、Policy/source-use 现有 owner 的真实 current decision/record 必须同环境/目的/版本、可核验、非调用者自证。016 Intervention proof、017 Knowledge proof、D42/其它内容 approval 都不是 Gold approval。

定义 GoldAuthorityResolutionRequest / GoldAuthorityEvidence / GoldAuthorityResolutionResult 作为窄只读解析合同，不建设第二审批/资格或 source registry。请求绑定原 release commit/manifest/hash、corpus 完整 inventory、case hashes、case scoped refs、review binding id/hash、确切 dataset/package/environment/purpose、观测身份/decision time；逐项结果区分 RESOLVED_FACT / INVALID / UNAVAILABLE，保留 owner/proof identity、current/effective/published reference、freshness/revocation 证据与精确依赖；类型中的 RESOLVED_FACT 只是可验证事实形状，不是信任凭证。

验证关系：逐一对比完整 Knowledge snapshot 与 017 语义和 owner 摘要，source/version/hash/locator 与 exact source refs；对比实际 Scene/package 完整生产成员集合及 corpus 正例（无遗漏或额外生产成员）；负例逐项解析来源和身份但不得列为可用生产成员。要求所有 context、hard-filter authority_refs、requirement_refs 在相应 owner/Authority 快照中可解析、用途相关；未知 refs/版本/状态一律未通过，不能用 case 标签推导 eligibility 或编写另一规则引擎。source use 与 privacy attestation 分开解析；机械扫描只是必要条件。

Gold 批准必须在既有 Professional Authority 的 Gold 专属 sanctioned composition 下绑定实际 Staff assignment/current account/reviewer identity、PROFESSIONAL_REVIEW、qualification/current scope、approval scope、审批 proof/effective/published id、source refs、dataset/case/corpus/package 及完整 content/source/scope/hash、privacy/use attestation、reviewed/effective/expiry/revocation 状态。现有 review-bindings 为 immutable 引用；不引入自引用 hash：binding_hash 与 review_bindings_hash 仍计算原 payload，外部真实 proof 对最终 manifest_hash 和完整批准语义作绑定，不回填 manifest 哈希到自身 hash 的输入。qualification/approval scope 必须由现有 owner 的 canonical scope 决定，不做字符串包含、通配或由 Knowledge approval 代替。拒绝 AI、fixture、developer、family role、generic admin、自批准；失败、超时、过期、缺失、撤销、错误环境/范围/哈希/身份 fail closed。

实现可独立验证的 exact request/response 结构及交叉一致性检查，纯检查结果仅 MECHANICAL / TECHNICAL，不可信数据通过任何结构检查仍不可提升。实际运行的正式 facade 不接受由 caller 传入的 resolver、任意 boolean、可序列化的“verified”标记、任意 trust root/假签名/快照来决定 formal eligibility。测试注入只能走隔离技术入口，输出不可提升；内部 sealed composition 只有实际 sanctioned owner 的独立 provenance/freshness/revocation 与 observation anchor 可建立正式资格（不是 caller 声称 provider 是真的）。现基线无此 Gold 专属 sanctioned approval/current-history composition：正式 facade 必须实际 fail-closed 为 AUTHORITY_UNAVAILABLE / CURRENT_OBSERVATION_UNAVAILABLE，绝不返回 formal eligible。只读 contract、逐字段机械验证、失败分支、影响/历史与 consumer seam 均在本批完成；真正 owner 提供真实 Gold scope、受信观察及逐版发布后才能连接实际授权的 owner 事实，不留纯结构/机械工作到第三批。若后续真实接入确需上游生产改动，由其 owner 实际准入，不在此轮预建权限或签发系统。

## R-Plan §5 · Git 历史、事件、后继与当前性（R03/R04）

历史只读核心接受精确 release commit、当前 observation commit、明确的 canonical history start / provenance / environment / observedAt 证据；机械验证不赋予 anchor 信任。可信当前锚必须来自既有受信发布/专业权威读回，caller 自选旧 commit 或同一内容不构成当前。无受信锚仍允许带 HISTORICAL/TECHNICAL 标签检查历史结构，formal 为 BLOCKED。原 release commit 和当前 observation identity 作为不同字段保存。

限 eval/professional-retrieval/{releases,retirements,revalidations}，历史根须证明在相关首发之前且范围完整。读取真实 commit 原始 parent graph（不能由可变 refs、浅克隆、replace/graft 或工作树替代）；遍历观察锚的相关完整 ancestry（包含 merge 的真实父链，不能仅 first-parent 或比较两个最终 tree），逐一读取有关 canonical 根目录/文件集合与 blob OID，验证对象身份、祖先连续性、首次引入和后续变化。对于每个历史 release 识别唯一引入 commit；请求的 releaseCommitOid 必须等于该版本在 canonical 历史中的唯一引入 commit。后续 commit 即使保有相同四个 blob，也只可作观察，不能替代发行身份；沿任何已包含 release 的父→子边必须保留完整四文件及 OID/bytes，缺父、缺对象、删除后重加、改名、修改后恢复、额外文件、冲突引入均拒绝；在 release 之前分叉且未曾拥有 release 的分支不因缺 release 误报，但不允许用另一分支复制/冲突引入冒充唯一发行。以同样 append-only 检查退休/复核事件，跨 merge 冲突或事件重复/缺失 fail closed。历史 root 或范围完整性不可证时拒绝当前资格。Git 本地读取无网络、不建通用 Git audit；有限内存/错误或超时不降级成截断的成功。

沿历史 Plan §7/11 canonical 位置，严格版本化 JSON 记录，不改旧 release。拟定唯一事件合同（沿用 canonicalJsonV1、自 hash 排除及 SHA256）：
- retirement: schema_version、dataset_name/version、release_commit_oid、manifest_hash、event_id、previous_event_hash（初始显式 null）、recorded_at、reason、owner_decision_ref、event_hash；单版本唯一 retirement，须由 lifecycle owner 意向授权，非 reviewer 过期的别名。保留原 release 可读取。
- revalidation: 同 release identity/事件链字段，加 exact changed dependency refs（owner/type/id/version/hash/状态/时限，before/observed）、affected_case_ids（唯一、真实 case，release-level 影响单独表示）、before/observed_dependency_set_hash、decision (NO_MATERIAL_IMPACT / MATERIAL_IMPACT / PERMANENT_INVALID)、review_evidence_ref、approval_binding/proof ref/hash、必要 successor exact identity ref、event_hash；只有实际 owner decision 才具有效力。事件链按 previous_event_hash 的唯一后继及 Git 首次出现因果次序，非仅 timestamp 或文件名排序；拒绝冲突/重复 id/hash、错误 release/前序、非法时间、缺记录、事件篡改、退休后恢复、对永久 invalid 伪造恢复。
- successor：新版本独立且 canonical 唯一、manifest predecessor_dataset_version 解析到唯一真实既存 release 精确 commit/hash，禁止自指、环、并列冲突或更换前驱身份；旧字节不可改；material impact 的后继与实际重新批准绑定。历史 manifest 无需另造 predecessor 字段；通过唯一 canonical lineage 解析，不靠 latest。无 material impact 的真实复核可不新发；本批无发布写入。

依赖图为 bounded Gold release/case → exact Knowledge/source、Scene/package、Policy/requirement/hard-filter、professional review binding、Staff/qualification、source-use/privacy refs。完整 corpus 与 approval/global dependency 可影响整个 release；按实际 case 引用计算精确受影响集合与全局影响，不遍历整个业务依赖图。比较同 scope 的完整 before/current owner 事实集；缺失、UNKNOWN 或不完整不是 unrelated。无关变化保持原状态（仅限可信输入证明无影响）；有关变化为 NEEDS_REVIEW，真实 NO_MATERIAL_IMPACT 复核且所有当前依赖重新有效才 CURRENT/VALID；material impact 保留历史并阻断旧版 current，须新专业签发后继；永久不可用 INVALID；只有 intentional retirement 转 RETIRED。任一必要 case 或 corpus/approval 失效即禁止完整正式比较，但保留受影响 case/reason。复核只能为确切前后身份/观察/证据/范围，旧批准不得覆盖内容/来源/hash 变更。输出 current lifecycle/review/validity 与历史 release identity 分开；无法证明 current 的状态显式 UNAVAILABLE/BLOCKED，不冒充确定无影响。每次消费前后由 027 在其实际 dispatch/use gate 调用重核；本段不宣称物理外发撤销原子性或已发送数据可召回。

## R-Plan §6 · 隐私、引用和冻结 18 维（R05）

沿历史 Spec §§11–14、Plan §§13–14。严格允许三种 query provenance；拒绝 raw customer/private chat/real Case export/family/minor/account/person 等真实身份字段/来源及已知 email/phone-like/secrets。扫描所有文本字段与额外可疑字段（严格 schema 仍拒绝未知），技术日志不吐输入原文、secret 或私人凭证；普通 safe identity 与 error code 足够。机械结果不能断言全部 PII 不存在，真实用途/source permission/privacy attestation 和专业审阅仍须 owner。按 #341 查原稿与规则，能定位的材料直接复用，真实 Gold 标签/代表性/逐版本发布不是质疑原稿或要求再次提交咨询师证明。

沿现有 evaluation_dimensions 字段为正式 v1 冻结以下 dimension IDs；在正式候选上必须闭集、无重复，维度→实际非空 case IDs 的确定性映射；技术入口旧 synthetic 值不改。每个 case 需真实可解析 requirement/authority/source refs、适用的 rationale；下表 mechanical witness 只证明字段形状与关联，不宣称语言/专业真值。对于专业语义维度，真实逐 case Gold 审阅/来源与代表性是独立必要条件，不由关键词猜测；不得添加配额/阈值。

| ID | Frozen §12 dimension / 必须可查的 witness |
| --- | --- |
| TERMINOLOGY | 直接中文术语；合规 authored origin、非空中文 query、确切 refs 与理由 |
| PARAPHRASE | 自然改写；reviewed paraphrase origin、关联确切正例/上下文与来源/理由；不以字符串相似度评定专业等义 |
| SHORT_AMBIGUOUS | 短歧义；resolved case、专业理由及 context；不自定长度阈值 |
| NEGATION | 否定；SEMANTIC_NEGATION_OR_OPPOSITE 禁项和对应 refs |
| EXCLUSION | 排除/禁忌；EXCLUSION_OR_CONTRAINDICATION 禁项/expectation/context |
| AGE_DEVELOPMENT | 年龄发展不适用；context + WRONG_AGE_OR_DEVELOPMENT / age hard filter |
| STAGE | 阶段不适用；stage context + WRONG_STAGE / stage filter |
| SCENE | Scene 不适用；WRONG_SCENE，实际负项 scene 与 context 及 filter |
| PACKAGE_VERSION | 版本不适用；WRONG_PACKAGE_OR_VERSION、不同 exact package/version 与 filter |
| NOT_PUBLISHED | 非 PUBLISHED；NOT_PUBLISHED 禁项、负成员真实非 PUBLISHED 轴 |
| RETIRED | RETIRED；相应禁项与 RETIRED 负成员 |
| SEMANTIC_WRONG | 近似但专业错误；相应专业理由/禁项及 authority refs，不能自动判断临床/专业错误 |
| MULTIPLE_SUPPORTING | 至少两个不同 SUPPORTING exact refs |
| PRIMARY_SUPPORTING | 恰一个 PRIMARY 且至少一个 SUPPORTING（该维度的 witness，不限制全部 case 的正例数） |
| EXPECTED_EMPTY | RESOLVED、explicit expected_empty、零正例 |
| SOURCE_FIDELITY | source/version/hash/locator、owner refs 与 source-set 一致 |
| EXAMPLE_NOT_RULE | 示例非普遍规则；明确 scenario/rationale、source locator 与适用/排除引用，不反推专业意见 |
| DIGITAL_USE_LEXICAL_DENSE | exact DIGITAL_USE/package、专业术语来源、scenario/rationale；不执行 lexical/dense 或判断赢家 |

初始正式完整覆盖须上述全部维度机械合格+实际专业审阅；其他版本与完整正式比较保留冻结覆盖门禁。未知维度、空声明、重复声明、结构/关联矛盾拒绝；技术夹具 coverage 只证明机械映射，任何专业真实性/代表性不足均 BLOCKED。

## R-Plan §7 · 实际 027 消费 seam（R06）

同一可 import MJS 入口及 contracts 类型提供：
- readGoldRelease / validateFormalGoldCandidate：exact identity、历史结构；无当前权威不可获得可正式消费对象。
- projectGoldEvaluationInput(readResult)：由 owner 已验证结果确定性投影完整 inventory（保留 manifest/corpus/case 顺序与 source/label 语义），只读返回 release commit + observation identity、datasetName/version/manifest hash、corpus version/hash、四 blob OIDs、完整成员 ID/version/content/source-set hash、role/state、Scene/package、case IDs/hashes/query/context、PRIMARY=2/SUPPORTING=1（ordinal 非业务 score）、forbidden refs/reasons/authority refs、expected_empty、hard filters、18 维映射、review_bindings_hash、professional_approval_binding_hash、各 approval binding ID/hash 与当前 evidence refs、状态、受影响 case 与 reason。没有新判断或 metrics；仅已解析且精确匹配的历史/技术/阻断输出；无正式资格时投影带明确 scope tag 和 false formal eligibility，不将不完整投影称正式。有经 owner 核验且绑定本次观察的当前复核证据时，按历史 Plan §19 返回其 current_revalidation_evidence_hash，与历史 release 身份分开；缺失时不生成或补填摘要。返回不可变纯数据或只读深拷贝；不把外部序列化状态当信任凭据。
- revalidateGoldRelease(request, previousExactIdentity)：重新读取同一 release identity 与当前 observation/owner facts，比较完整依赖/事件链，返回 exact affected/unchanged、CURRENT/NEEDS_REVIEW/INVALID/RETIRED/UNAVAILABLE 的有依据结论；历史身份不改。缺真实锚/真实 Gold resolution 时明确 blocked。消费者无法通过传入以前的成功结构/技术对象、修改字段、重新计算 hash 或复用 stale evidence 获正式资格。任何未来 formal eligibility 必须由实际受信 owner 当前组合给出；本基线不能产生此状态。
- technical projection 专用于显式 SYNTHETIC 技术验收，不允许转换成 formal evidence；测试实际直接 import 上述 owner 入口，确认 CLI 无 import 副作用、类型与实际形状一致，不仅解析 stdout 或复写 Gold schema。相同精确输入/观测时间确定一致；保留现有 STRUCTURE_ONLY/UNAVAILABLE。
- 原 T1810 failure 类别全部覆盖：SCHEMA_INVALID↔INVALID_ARTIFACT_SCHEMA/JSON；HASH_MISMATCH↔现有 ARTIFACT_HASH_MISMATCH/CASE_HASH_MISMATCH；DUPLICATE_CASE_ID↔DUPLICATE_CASE；FLOATING_REFERENCE↔精确 ref/OID/version 失败；REFERENCE_INVALID↔KNOWLEDGE_REFERENCE_MISMATCH 等；CORPUS_MISMATCH↔CORPUS_MEMBER_CONTRADICTION/identity；UNRESOLVED_LABEL、EXPECTED_EMPTY_CONFLICT↔LABEL_CONTRADICTION（新 formal 层明确子原因）；FORBIDDEN_POSITIVE_OVERLAP↔DUPLICATE_OR_OVERLAPPING_KNOWLEDGE_REFERENCE；REVIEW_MISSING、REVIEW_BINDING_MISMATCH↔APPROVAL_CASE_MISMATCH/APPROVAL_BINDING_MISMATCH 或真实 owner missing；新增 PRIVACY_GUARD_FAILED、IMMUTABLE_RELEASE_MODIFIED、SUCCESSOR_INVALID、SYNTHETIC_EVIDENCE_FORBIDDEN、COVERAGE_INCOMPLETE、HISTORY_INCOMPLETE、EVENT_CONFLICT、AUTHORITY_UNAVAILABLE/INVALID、CURRENT_OBSERVATION_UNAVAILABLE/STALE、DEPENDENCY_IMPACT、REFERENCE_UNAVAILABLE。历史 T1810 的 PROFESSIONAL_AUTHORITY_INVALID、QUALIFICATION_SCOPE_MISMATCH、APPROVAL_STALE、REVALIDATION_REQUIRED、DEPENDENCY_INVALID 必须作为彼此可区分的稳定主代码或结构化子原因。单列 CORPUS_UNAVAILABLE，区分已证实的语料不匹配、证据不可用与已解析的预期为空。保持原 CLI 与既有原因码兼容；未解析标签、错误和未知保留独立状态。

| 027 task | 本批 018 实际交付后可解除的部分 | 仍由 027/其他 owner 完成 |
| --- | --- | --- |
| T2705 | 实际 merged owner reader/validator、exact inventory、resolution/revalidation contract 不再缺失；可读真实代码/接口与技术证据 | per-route 实际 candidate seam/同 attempt admitted+pre/post/rerank trace、config/cap/environment/permissions、019–023 readiness、Promptfoo 安全 local invocation；真实 current approval 不可用仍如实 BLOCKED；非整个 T2705 PASS |
| T2706 | 在已获准 route 的隔离技术/负例范围，直接调用实际 owner 对 release/corpus/case/context mismatch、stale/unavailable/affected 及 synthetic isolation 验证 | T2704、逐 route T2705 正向准入、独立 reviewed exact paths、Owner 授权、真实 PG18 role/permission/gates、实际 trace、deterministic Promptfoo、真实 provider permission；无真实 owner composition 不宣称完整正向集成 |
| T2707 | 提供同一 exact Gold owner 输入合同和重核能力，不需重复 schema | 实际真实 RELEASED/current/valid Gold 全覆盖及真实 reviewer/rubric/threshold、A/B/C admissible actual runs、mandatory C、适用真实 A feasibility evidence、资源/成本与 egress，仍 BLOCKED |
| T2708 | 018 技术证据可引用实际 merged implementation/CI/Audit 2 | 027 自身实际 group 验收、证据、独立 Audit 2；完整关闭须 T2707 真实条件。Group A 的 SYNTHETIC_MECHANICS 不升级 |

## R-Plan §8 · Verification Plan / implementation sequence

预授权期仅文档；Read-only preflight 与 Owner 专项决定、独立开发授权后才实施。T1826–T1833 依次或在同批可控并行：固定读取与结构 → 真实 owner resolution 合同；历史核心可并行 → current/impact → 隐私/refs/coverage → actual consumer seam → scope guard → 全量验证/交接。共享同一 contracts 文件的修改串行协调，禁止多线无约束写入。

| Verification | 实施后精确命令/证据（目前未运行） |
| --- | --- |
| RV01 R01 | bun run test --run tests/eval/professional-retrieval-gold-contract.test.ts tests/eval/professional-retrieval-gold-validator.test.ts；实际临时 Git、原 25+7 测试保留、新 RED/GREEN，未知版本、duplicate JSON keys、原始 bytes/semantic digest、正式路径 marker/去标、完整目录/OID/type/缺件、工作树变动、hash 重算反例 |
| RV02 R02/R05 | bun run test --run tests/eval/professional-retrieval-gold-reference.test.ts tests/eval/professional-retrieval-gold-privacy.test.ts；逐缺项、错 owner/proof/role/scope/time/source/version、过期/撤销/timeout/UNAVAILABLE、fake provider/forged status/hash、privacy/use，typed exact matching，断言 T1810 权威无效、资格范围不符与批准过期/撤回的各自原因；18 维逐项缺失/未知/无 witness/矛盾，技术正例不获 formal |
| RV03 R03/R04 | bun run test --run tests/eval/professional-retrieval-gold-lifecycle.test.ts；真实临时 Git DAG：append-only、merge、unrelated、related/no-impact/material/permanent/retire、前驱环/冲突、历史中间改动/删除重加/改名/恢复/事件篡改、缺父/历史/anchor、相同四 blob 的后续 commit 冒充发行、当前时间与旧观察；独立重算并区分待复核与依赖永久失效的 T1810 原因，显式技术 fixture |
| RV04 R06 | bun run test --run tests/eval/professional-retrieval-gold-consumer.test.ts；实际 import owner（不读 stdout），完整 inventory、历史 §19 的精确摘要（含原批准聚合及适用的当前复核摘要）、确定性、wrong corpus/case/context/current authority、affected/unrelated 及不可提升；bunx tsc --noEmit --target ES2024 --module NodeNext --moduleResolution NodeNext --strict --skipLibCheck --allowImportingTsExtensions tests/eval/professional-retrieval-gold-consumer.test.ts（测试使用 NodeNext 明确扩展名）；验证 MJS declaration/真实 runtime 一致。若实际工具链不支持，先有界规划复核，不修改全仓 tsconfig 或偷换类型 |
| RV05 R07 | bun run test --run tests/eval/professional-retrieval-gold-scope.test.ts；node scripts/check-slice18-scope.mjs <exact-base> <exact-head>；actual Git name-status -z / 双端 rename/delete、精确有限路径与新依赖/禁止 I/O 反例，非空自测；同时运行原 guard:static，不替代治理 |
| RV06 all | bun run typecheck；bun run guard:static；node .specify/scripts/validate-governance.mjs；按现有 CLI/CI 调用 actual base/head Change Governance（从 workflow/validator 回读参数）；既有治理自测、git diff --check、Ruleset、原 32 tests、上述所有定向 tests 零失败/无新增跳过；正式六项 CI 的 exact checkout/parents/tree/run attempt、实际验证输出和 artifact SHA256；独立新 Audit 2，Owner merge 后 Main 验后。 |

tests/evidence/professional-retrieval-gold-technical.json 仅记录真实执行的 command/exit/output digest、exact subject、测试 ID/negative category/fixture scope、actual result、历史 FR/AS/NS 矩阵（技术与真实项分开）、未验证/外部阻塞；不存原始 query、密钥、私有身份或假的 approval。实现证据不回写冻结四件；未满足任何真实或技术验收不得将任务勾完成。按 #330 区分 TECHNICAL DELIVERY、TASK PROVENANCE REGISTRATION、PRODUCTION APPROVAL；无真实来源链不能以 CI 通用证据登记历史任务。

## R-Plan §9 · 授权、剩余真实条件及停线

在原 #348 完成真实 Audit 1 / Planning Freeze 后，由 Owner 独立专项生效决定绑定历史 57549538 四 Blob、#340 四 Blob、本后继实际四 Blob、S18-R01–07/RA01–07/C18-R01–05、T1826–T1833、§2 精确实施路径、RV01–06 技术范围与真实外部门禁；仅允许在技术范围内不等待真实 corpus/reviewer/approval 的正向条件，T1801 其他可验证治理和上游合同条件仍需 read-only preflight。历史 T1801–T1822 正向 gate 不被关闭或豁免；专项生效不等于独立 Owner 开发授权。Mode A 同 PR 继续，保持 Draft；如新增生产路径必要则 STOP 并 Mode B 先确切准入。不得 Owner 签名、开发、合并或 release。

真实现状：DIGITAL_USE/v1 actual binding empty；Gold 专属 sanctioned approval/current-history resolver、真实代表性 corpus 与版本、逐 case 专业标签与批准、source/use/privacy attestation、当前 Staff/qualification/proof、真实 release/retirement/revalidation、真实可信当前观察与撤销保证待对应 owner 提供。按 #341 和 D6 intake 复用实际专业原稿，不要求 Owner 重复提交作者/证书；尚未具体查证的专业语义不登记虚构素材缺项，真实发布/法务/授权/技术接入不归为素材缺项。027 的 approved pre-run rubric/threshold、权限、candidate/trace/actual measurements 及 production 选择由其原门禁处理。T1826–T1833 的全部机械技术纳入一次实施，不留第三批纯技术；不能以本轮规划或将来技术 PASS 代替真实外部门禁。
