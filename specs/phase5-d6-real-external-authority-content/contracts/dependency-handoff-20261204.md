# D6 接续：B03 / 13 / D42 / D04 最小依赖交接

> 接续更正：后续已沿实际代码确认内部发布/退役模块存在，不能再将“发布系统责任方”统称为未识别的外部系统。见 [内部受保护使用准入提案](internal-publication-use-proposal.md)；真实资格与版本批准仍不从内部代码推导。本文保留上一轮核对快照，不替代该新增技术方案。

## 结论与边界

- 核对基线：Main `d7ae2d18dfe057afba55e3f16a14035540fe7480`；#320 准确 Head `0d87e99d6661278c4b3dee9aeb5e27632c123b54`，仍为 OPEN / Draft，Integration Tests 为 FAILURE。
- 沿用 Phase 5 D6、[既有任务](../tasks.md)和原 Slice 12/16/17 消费接口；本记录不是新规格、开发批准、独立审计、专业批准或任务完成凭证。不改任务勾选，不改 Authority、所有权登记、生产代码或原开发 AI 分支。
- [#341](https://github.com/pyxm1618/xiaoshuyin/pull/341) 已合入。Owner 对咨询师原稿专业性的确认可直接复用；不再要求原作者姓名、机构、证照或对已有原则重复专业审核。特定版本发布、运行时审核者资格/Staff 授权、数据用途与撤回保证仍各自核验。
- 本次确认并消除了 D42 的“原稿在哪里、现有版本是否忠实转录”的查找依赖；未新增解决任何生产发布或安全规则依赖。B03、13、D42、D04 均不能据此结项。当前不能声称“技术全部完成，只差外部批准”。
- 缺失结论限于两份仓库 Word 原稿、现行生产接口/绑定、D6 文件及指定 PR 的可见记录；不能反推 Owner 私有保管渠道不存在记录。最小请求是提供已有记录的有效引用/访问渠道，不要求重新制作已有材料。

## 已有交付：直接继承，不重复开发

| 交付 | 本次核对及限度 |
| --- | --- |
| [#268](https://github.com/pyxm1618/xiaoshuyin/pull/268) | 已合入的专业/发布输入交接，不是专业批准。其原稿出处、hash 与现有接口可继承；其中重新审查全部原稿、追问原作者身份/证照的请求不得覆盖 #341。 |
| [#291](https://github.com/pyxm1618/xiaoshuyin/pull/291) | 已合入 Safety 规则与业务证据交接。普通消息先保存，再由合法内部调用者评估；01002F/01003F 的优先分流不能替代 HOLD decision。 |
| [#314](https://github.com/pyxm1618/xiaoshuyin/pull/314) | Main 的 `app.ts` 在授权读到既有 HOLD 后返回 ALREADY_HELD，不再先要求规则提供方可用；这不是普通输入触发新 HOLD 的规则或接线交付。 |
| [#325](https://github.com/pyxm1618/xiaoshuyin/pull/325) | A5001/A5002 对畸形、过期、不可用发布证明的消费修复已合入；不是实际问卷发布，也不是 D04 的跨读取/判定撤回保证。此处不重新审查或开发问卷。 |
| [#107](https://github.com/pyxm1618/xiaoshuyin/pull/107) | D6 既有组合接口与合成机制矩阵已交付；历史报告明确真实 Safety/资格/批准/知识绑定缺失。不要把旧 tasks 的 pending 概述当作所有机制从未开发。 |

## 原稿与 D42 精确发布对象

直接查读 DOCX 的 `word/document.xml`，并核对现有 Markdown 与生产转录，不作专业内容补写。

| 原稿 | SHA-256 | 已定位内容 |
| --- | --- | --- |
| `Docs/reference/手机使用合约模版.docx` | `9cfc0dc42e42144f48c3c3a31f27449c3c2d088121db9e22fe23db83a6370129` | Word 段落 62 起示范，157/264/371 起示范 2/3/4，479 起 FAQ；Markdown 四示范分别见 93–219、224–332、337–428、429–525 行，FAQ 529–705 行。 |
| `Docs/reference/沉迷手机_需求文档.docx` | `b81d28907acab6f0b307638468c4285417b322b698026924b8d7c2d1250cc324` | 段落 123 的严重情绪选项、311/323 的优先分流、1413 的手机信息安全建议、3070 的合约模板/示范。已有原意可以复用，但未定义普通输入进入 HOLD 的确定性规则。 |

现有生产转录 `packages/scenes/digital-use/phone-use-contract-content.ts` 的 Git blob 为 `deaee824c40e44e7ec7ecdedd2377e59fd446737`。源 Markdown blob 为 `97a8db200013746faff64230ab7cbf5f15b41615`，与代码 `sourceBlob` 相同。

| 发布绑定字段 | EXAMPLES | FAQ |
| --- | --- | --- |
| scenePackageVersion | `v1` | `v1` |
| contentVersion | `phone-use-contract-v1` | `phone-use-contract-v1` |
| sourceBlob | `97a8db200013746faff64230ab7cbf5f15b41615` | 同左 |
| contentHash（现有 `hashPayload`） | `1c97ae71cd9bbbeeadd28fff966f1a9bfb67a0cb70e092e492a46901c990b265` | `3796fcf9120c2c8786e29e8925bdc89f9d398a218dd68811b42a94419baac7c0` |

现有接口是 `PhoneUseStaticProfessionalContentAuthority.resolveCurrentPublication(binding, signal)`，由 examples/FAQ 普通路由消费。两种 asset 分别绑定；不能用 FAQ 的证明替代 EXAMPLES。转录的 `professionalReviewStatus=NOT_APPROVED` 和 transport 的 `approved=true` 都不是实际发布记录，也不能用修改字段补造批准。

**不是要求重做专业审核：** 原稿可用于转录与既定流程，但不能把与现行 Authority 冲突的旧表达自动发布为当前专业建议。已定位的发布冲突包括示范 2 第 332 行“打人赔偿游戏机”、FAQ 第 641 行“不再反复”的确定性承诺、第 677–679 行“提前约定就不会造成负面影响”。当前《总产品需求》§24 / 《V1产品需求》家庭计划、安全及复盘边界已经禁止普通化伤害交换、不利影响自动豁免和保证结果。先查现有勘正/发布排除记录；若没有，仅由相应 Owner 决定这些具体旧段落的发布处理，保留原稿，不要求全文重审，不由 AI 代写替代专业意见。变更发布字节时须使用新版本/hash，不能沿用上表旧 hash 冒充新内容批准。

## 四项依赖与最小材料

| 项目 / 既有任务 | 具体缺失对象及版本 | 应由谁提供什么最小记录/决定 | 到位后复用的工作 |
| --- | --- | --- | --- |
| B03；D6 T002/T008；V1-C25、技术 §18.2/§27 | 普通输入触发 HOLD 的 Safety Policy / Rule Asset。实际 `policyRef/policyVersion/ruleRef/ruleVersion` 尚未定位，不能命名虚构版本。原稿的分流/隐私建议不定义该规则。 | 实际 Safety 专业治理/发布责任方提供已有获批规则与版本/当前有效性出处；只覆盖真实要求的输入条件、HOLD/NO_HOLD 及缺失/未知/拒绝/冲突处理。相应业务证据/Consent/Compliance Owner 指明规则所需输入的合法产生操作、来源、用途与撤回约束。无需另建专业平台或泛化风险目录。 | `SafetyProductionAuthorityProvider` + `createSafetyProductionService`。目前源码只定位到服务声明，没有普通输入调用接线；获准后保留消息成功回执、在独立后续调用中消费合法 Evidence。缺输入时不补低风险、不以用户 risk boolean 或 AI 猜测替代。 |
| 13；D6 T003/T004；V1-C34/C35/C37、技术 §40 | 运行时审核/发布所用的真实 current qualification、匹配 scope/有效期/撤回来源及独立 PROFESSIONAL_REVIEW assignment。Owner 对原稿专业性的确认已存在，但尚未定位可供接口消费的对应记录。 | 现行专业资格记录保管方及 Staff Owner 提供已有记录引用、实际 Account/Person/assignment 绑定和适用范围/有效性查询。**不追问原稿作者姓名、机构或证照，不要求再证明原稿专业性。** 若现有记录不能授权当前发布操作，只决定该操作由谁合法负责。 | `ProfessionalQualificationProvider` / `ProfessionalApprovalProvider`、Slice 16 的 qualification/approval port、现有 Staff 授权。不同资产 scope 不自动互通；不能用普通 Staff 或 Family Manager 身份补资格。 |
| D42；D6 T004；Slice 12 T1221；V1-D42 | 上表 EXAMPLES 与 FAQ 的 exact current APPROVED/PUBLISHED 证明及 Scene `v1` 纳入/适用范围；材料和精确 hash 已有。 | 原发布责任方提供已有 `packageId/approvalProofRef`、资产及 hash/source/version 绑定、有效/发布时间、current 状态与运行时 reviewer/assignment/qualification 引用。若旧段落已有勘正或排除决定，直接复用；若发布内容改变，只补新版本处理决定。 | 现有 `resolveCurrentPublication` 与 examples/FAQ 路由。无需新建 CMS、重复转录或重新设计 FAQ；材料到位并核对准入后再做真实发布/消费验收。 |
| D04；#320；Slice 16 T1605/T1607、FR-034–036/040–043；D6 发布交接 | #320 的 exact proof 所依赖专业发布、qualification、Staff 授权撤回，如何约束**实际家庭事实读取和最终判定**。只读 resolve/revalidate port 没有可验证的跨阶段撤回协调。 | 实际发布系统责任方明确撤回何时生效，提供现有系统可执行的锁/租约/fencing 或等价受保护使用机制及失败/崩溃语义；Staff/资格/数据用途 Owner 说明各自撤回如何参与该边界。必须覆盖读取前、读取期间及最终判定，不接受仅签名、TTL 或“最后再查一次”。若现有系统不支持，明确继续不可用；不能仅凭政策文字或 Owner 承诺声称已解决。 | 交回 #320 原开发线按真实机制收紧同一 PR。不要在 D6 重写 eligibility 或新建第二批准账本；新候选需真实双向竞态证据、准确 Head 的独立 Audit 2 和正式 CI。 |

## #320 阻塞必须保留

已直接读取其准确 Head 的代码：`finalProfessional = await revalidate()` 后，实际 `resolveFacts` 前仍有 `requireFamilyAction` 和 `refreshFactReadControls` 的异步等待。撤回在该窗口生效时，读后丢弃 `requestedFacts` 并不能撤销已发生的数据读取。最终专业复验后直接构造 `authorization: 'PASS'` 等快照，也不能独立证明其他相关权限在最终判定边界仍有效。

本地 definition lifecycle chain lock 只与该库已有 lifecycle mutation 协调，不自动锁住外部专业发布/qualification/assignment。`InterventionProfessionalAuthorityProvider` 当前只有 `resolve/revalidate`，不承诺 lease、受保护 callback 或使用 fence。因此不能通过调整几次 await 顺序消除原审计问题。Main 的 `verifyCaregiverReleaseSet` 是目录集合证明接口，也不能推导为家庭读取和最终使用的撤回保证。

继承 [原暂缓记录](https://github.com/pyxm1618/xiaoshuyin/pull/320#issuecomment-7346449029)及[原返修评估](https://github.com/pyxm1618/xiaoshuyin/pull/320#issuecomment-7346995941)：原 190 项实库报告是历史机制证据，使用合成授权，不是实际发布系统保证；当前 Head 托管 Integration Tests 失败仍是独立门禁，不替它推断原因或改断言。

## 可立即推进与不得启动的工作

1. **已完成本次查找/转录身份核对**：交给 D42 原发布线直接使用上表；不再安排查找作者/重审全文/重新转录任务。
2. **现在可以做**：D6 T001 对已有审批记录做只读定位与访问渠道交接、将真实记录映射到现有接口字段；发布方确认 D42 的精确版本和上述具体旧段落处理；发布系统责任方提供 D04 可执行撤回语义。这些不需修改生产代码，也不依赖全项目审计。
3. **材料与必要准入到位才开发**：T002 的普通输入确定性规则接线、T003/T004 的真实资格/批准提供方接线、D42 实际发布消费、#320 同一 PR 的真实受保护读取/判定机制。仅冻结接口存在或 #268 合入不等于新的开发授权。
4. **不启动**：缺材料时反复改 unavailable defaults、重做专业资格系统、创建新专业平台、扩问卷/Gold/新干预范围、另开 #320 实现线。

## 本次验证证据及未验证范围

- DOCX ZIP/XML 读取及 SHA-256 实测，未改原稿。Word 段落编号为 `word/document.xml` 中所有 `w:p` 的文档顺序（含表格）。
- Node 只读断言实际运行：4 个 `example.sourceText` 和 `faq.sourceText` 均为源 Markdown 精确子串；实例数为 4；现有 sourceBlob 一致；直接调用生产 `hashPayload` 得到上表 hash。该检查不产生任何专业或发布批准。
- GitHub 实际回读 #320 Draft/Head/六项检查与指定 PR 记录；当前 Main 该次回读五项 success、Integration Tests 尚在运行，未声称全量 CI PASS。
- 本机 Node 为 `26.7.0`，不是冻结的 `26.13.0`。本次未跑生产数据库、真实外部服务、正式全量回归或新独立 Audit 2；不把原 PR 历史测试报告记成本次 fresh verification。
- `node .specify/scripts/validate-governance.mjs` 实际输出 `Spec governance validation PASS`；交接文件 1 个本地链接存在性检查通过。它们只验证协调文档，不代表生产验收或已提交变更的 exact-head CI。
- 原工作树与 #320 分支未修改。本工作树仅增加此协调交接文件；尚未提交、发布 PR 或合并。
