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
