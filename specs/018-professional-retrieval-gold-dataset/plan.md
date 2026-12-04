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
