# 运营①：专业知识候选版本清单｜增量规格（017 × C3）
基线：pyxm1618/xiaoshuyin integration/dot-v1 @ fcc8f8e5e47a67437080a692db35b3464b492705，tree 667ecaa28da5437dce5dcf15943439787cebc722。规格供独立计划审核；不是实现、专业签发或上线凭证。

## 一条用户任务
具备有效 GLOBAL PROFESSIONAL_REVIEW 的工作人员重新登录，能看见实有的专业知识候选版本、修订号、状态、最近更新时间以及当前有效来源快照登记了几条来源。界面名「专业内容候选版本」。这是行政元信息清单，不是「我的待审」；无任务分派，不声明专业资格，不提供审核、编辑、批准、发布或正文入口。自己创建的候选可按同样的现行行政权限查看：作者身份不下发，清单不表达可自审；不同获准GLOBAL工作人员依法可看到同份清单，不能笼统要求“所有其他Staff都拒绝”。

## 冻结 HTTP 合同
GET /api/v1/staff/professional-knowledge/candidates[?after=<version UUID>]，operationId=listStaffProfessionalKnowledgeCandidates，现有 Bearer。拒绝任意 actor、scope、assignment、limit、筛选参数或空/多值/非法游标，按原422验证；响应 Cache-Control: private, no-store，错误亦不载数据。
200 响应结构固定：{reviewEligibility:"NOT_ASSESSED",items:[{knowledgeId:UUID,versionId:UUID,semanticVersion:string,revision:positive integer,reviewState:"PENDING"|"NEEDS_REVIEW",updatedAt:UTC-ISO毫秒,sourceCount:nonnegative integer}],nextAfter:UUID|null}，每层严格禁止未知字段。仅选 lifecycle_status=CANDIDATE AND review_state IN (PENDING,NEEDS_REVIEW)，不把已发布/退役/过期或 CURRENT 版本算候选。semanticVersion 按正式版本号字段原样，不从内容抽标题；时间取真实版本 updated_at 统一 UTC 到毫秒展示，不参与分页或权限判断。列表以「版本号 · 修订号 · 实际更新时间」作为可读线索；同秒同号时使用完整真实版本标识区分（或可展开查看，无跳转/写入权限）。源数量沿既有017 `lockProfessionalKnowledgeVersion`（repository.ts L451–462）与 `getProfessionalKnowledgeVersion`（L995–1007）的有效快照语义：同一version内选 MAX(knowledge_revision <= v.revision)，仅统计该次真实快照的登记条数，不累计历史、不混入未来revision或其他version。状态单独变更可继承上次快照（r1两条来源、r2仅NEEDS_REVIEW无新来源仍两条；r3新快照一条则一条）；真实无登记才返回0。故障或真实证据矛盾走既有错误路径，不得伪空。显示「当前登记来源：N 条」，不是已核实来源数，无来源链接/原文/作者等。禁止使用自由 key/source_ref/locator/metadata 推断标题或专业出处，禁止选择正文与hash后在客户端遮蔽。
固定每页20条，按 version id ASC，严格 id > after，不逐行COUNT/不回总数，21条探下一页，nextAfter等于本页末条实际versionId；≤20置null。after只是排序边界，不查它是否存在；每页重新验权。活清单不是跨请求历史快照，候选状态可变化，不保证历史版本不变。
认证无效/到期/epoch过期401；认证仍有效但无当前精确全局授权/已撤回403；查询非法422；真实依赖/数据故障原500（可准确判为现有503语义时须先双端订明；本冻结不新增503）；授权有效且真实无匹配行200空，绝不把无权、超时或故障伪装为“0项”。所有失败无敏感数据/内部原因。无手机号、家庭/儿童数据、账号/人员标识、原文、自由标题、任意来源引用、审批/完成状态或正式人员资格。

## 证据与不含项
Docs/V1产品需求.md §22.2 L5894–5928，Docs/V1技术设计.md §28.10 L3929–3965；017 spec L71–111：版本identity与修订不同；能力、资格、批准、发布各自独立；家属不能读候选。025 SQL L9–98,109–134,224–276,336–380,461–498。
基线 generated openapi.json blob 511a0882cd506f39d69ade4cdbaa7691d07d1bae，只有 staff/me、授权控制、转介和数据权利的 Staff 路径，无此清单。017只给内部变更/专业审核服务，recordKnowledgeReview 独立验资格；不改或复用其写入路径。这里只覆盖运营①一个可验小能力，不是完整审核或版本管理平台。不新增持久表/迁移/临床规则/专业人员/身份源/外部请求。
