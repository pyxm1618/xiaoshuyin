# 运营①：曾发布的专业知识版本｜R1 规格候审

用户任务：具备当前有效 GLOBAL PROFESSIONAL_REVIEW 的工作人员，在不打开内容、不执行审核的前提下，分清 V1 Digital Use 中哪些版本曾正式发布、现在各是什么登记状态。名称为“曾发布的专业知识版本”；不是“当前可用版本”“我的审批”或专业资格证明。

GET /api/v1/staff/professional-knowledge/released-versions[?after=<version UUID>]，operationId=listStaffProfessionalKnowledgeReleasedVersions。原 Staff Bearer 登录；GET only，新路由不自动注册 HEAD，不增按 ID/知识项明细或搜索。唯一可选游标 after，禁止空、多值、非法 UUID、任意 filter、limit、scope、actor、assignmentId 或写入意图。命中新路由时认证前置 private, no-store，成功和错误同样不缓存；不发 ETag。

200：严格对象 {reviewEligibility:"NOT_ASSESSED",items:[{versionId,semanticVersion,revision,lifecycleStatus,reviewState,validityState,releasedAt,updatedAt}],nextAfter}。versionId=真实 UUID；semanticVersion=原受约束版本字符串；revision=真正正整数；状态分别为原 lifecycle 四值 PUBLISHED/SUPERSEDED/RETIRED/EXPIRED，原 review 三值 PENDING/CURRENT/NEEDS_REVIEW，原 validity 三值 UNKNOWN/VALID/INVALID，不相互推导。不偷读/对外增加 knowledgeId、标题、正文、有效窗口、知识键、source、hash、审核/批准人、Case、家庭、scope 或任意其他字段。两时间分别是 DB 原 released_at 与 updated_at，均 UTC ISO 毫秒，只展示，不用于授权、游标、推断使用资格。“退役”不必然有过发布；登记 released_at 非空、原四态、精确 V1 & DIGITAL_USE 仅确定待核范围，不能单独证明曾正式发布；还必须在同一现行 Staff 行政读权下，确证同版既有受控发布留下的本地 consumed approval evidence 与正式 RELEASED 审计是一致的原发布事实（内部布尔，不返回两种凭据或据其评当前资格）。待核项缺证/矛盾属于本页不可核500，既不出项，也不装作真实无项。PUBLISHED 不等于当前家庭可用；过了 effective_to 但 lifecycle 仍 PUBLISHED 就按 PUBLISHED 显示，不能替业务改为 EXPIRED；reviewEligibility 永远 NOT_ASSESSED。

固定20、UUID ASC/严格 > after、取21判下一页；nextAfter 为本页最后实际 versionId 或 null，无总数、无游标目标查验、无全历史快照。每页都独立验现权；合法无匹配200空；无/过期/epoch失效会话401，身份有效无精确有效Staff grant 403，无效参数422，行来源不可判/事务失败/多份不一致 grant/超时500通用无数据，不伪装空、无敏感报错。不同合法 GLOBAL 操作者可见同一目录。无真实资格 provider 仍可做行政读取，不是在任何环境取得专业审批。旧 candidate GET/T011/T014 不变。无新表/迁移/索引、GRANT、role、purpose、权限扩张、审阅动作、生产配置。
