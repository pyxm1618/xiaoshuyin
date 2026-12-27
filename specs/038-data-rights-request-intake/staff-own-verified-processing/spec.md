# 038 / 运营③：原办理人跨会话只读找回仍需处理的核定范围
状态：私有 Plan 1 R2（仅原核定物理提交证明退项），供限定独立 Audit 1。并非开发/CI/生产已通过。基线：pyxm1618/xiaoshuyin integration/dot-v1 b5a21d669208e7367303701595fbdfc0ad91a6cd，tree e026e3c0651b26235877ca92e68b6425726540df。#510 合后 CI 52117122292 / Spec 52117122318 成功。

## 原需求与既有边界
《V1技术设计》27a5960fc9b2a8adeb4ce9b44082d0af627ce05e §34.2 L4557–4575 明定向用户和运营显示实际未处理范围，不得虚报 COMPLETE。其他三部：总产品需求 97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29 §18；总体技术架构 f2e1589e3f87d1970f5ce342887fc7d3bf95dee4 §§13、18；V1产品需求 41a04a12db3d3a6ce59141e136de968f8a4944ee §§17、22、23。对应 U18、V1-C20/C21/C27/C28/C31/C33/C34/C35。21:59 掌门按 Owner 委托仅裁准当前原经办人仍需处理的原核定范围。既非全 Staff 权利查询，也非任何删除或外部清理决定。
原 038/own-message-scope FR01/02/04（blob 70683f20）、staff-own-pending-scope FR02/03（fd80229e）、staff-verify-receipt R1–R3（04b5de56）。旧列表仅未接手或本人已接手未核；旧按原键 GET 是已发那次操作响应丢失的精确回执，不接受本视图替代；申请人详情仅本人使用；保留所有原 T005/T006/T007/T012 行为。

## 单一用户旅程
原经办人合成 Staff A 核定了本人接手的同案一条 DELETE / OWN_DIALOGUE_MESSAGE；后来退出再登录，只从真实 /staff/me 的现时分派得到 Case，不依赖旧 requestId/幂等键、浏览器旧状态或申请人身份。仅在原核定权限仍启用、原人原授予链仍有效、原核定确实物理结算且实际义务尚未完成时，读到原 requestId、真实核时、原截止、实际状态和仍需处理的类别。只读页面不能执行、重核或改变申请。

## 可验收的公开边界
- FR-01 原路径 GET /api/v1/staff/cases/:caseId/data-requests，显式 view=MY_VERIFIED_PENDING_PROCESSING，cursor 可省略。既有默认及 MY_CLAIMED_PENDING_SCOPE 内容严格不变。新视图成功外层仅 {items,nextCursor}；每项仅 {requestId,status,verifiedAt,onlineDueAt,pendingCategories}。UUID；status 严格 IN_PROGRESS/PARTIAL/FAILED，读取真实已持久化申请状态，不按证据类别数、逾期或分项 FAILED 推算。两时间为原登记 UTC 六位小数；不延时/不重新计七天。该视图只处理一种申请，不另返 type、scopeKind、submittedAt、caseId。所有字段必填，不额外返回申请人/家庭/人员/消息/正文/raw 引用/资格/清理方法。
- FR-02 pendingCategories 1–9 个唯一、严格沿原顺序：SOURCE、EVIDENCE、CASE_PLAN_TASK、AI_RUN_CONTEXT_CACHE、MEMORY_EMBEDDING_INDEX、SCHEDULE_JOB、EXPORT、OBSERVABILITY、CONTROLLED_OBJECT。仅来自该核定操作 scope_version=1 的实际受保护传播项：同一类别存在 UNVERIFIED、PENDING 或 FAILED 则仍待办；NO_MATCH 本身不算。存在源矛盾、类别证据不齐或不可查不得猜空或补齐九类。该列表不证明实际执行/删除成功。
- FR-03 每页至多 50，(verifiedAt, requestId) 严格降序 keyset，51 项判断 hasMore，仅第50项决定 nextCursor。新视图独立 canonical base64url 游标，以 vp1. 为前缀，载荷为真实 UTC 六位时间/UUID（UTC微秒不经 JS Date）；沿既有 cursor 限长128和严格校验，不复用跨视图游标。坐标只分页，不是权源；换案或换人即使构造同游标仍以实授权过滤。禁止 client 指定 status/handler/targetId/范围或页大小；未知/重复/不规范值、GET非空body、非GET方法不得间接运行新读取（旧合法 HEAD 行为不改）。
- FR-04 仅真实会话当前 Account 与 Person、原 Case/Family，唯一当前 CASE DATA_RIGHTS assignment 加同一有效 GLOBAL parent 与原 claim 四元全部匹配，且原 scope 真实已核。这里“已核”只指在调用119的当前数据库顶层事务之前已经物理成功提交、其当前待处理事实也有真实已提交来源的核定；119自身必须拒绝原099命令同一顶层事务及任何SAVEPOINT内/RELEASE后尚未物理提交的核定，即使同一普通角色已经能读到原核时、slot、审计、九类，或已提前执行deferred约束。可见但不能证明此前提交的原己项按来源不可证处理，禁止返回其引用/时间/类别或伪造空成功；另一连接只见原待核行或因原锁暂不可核，均无该未提项；ROLLBACK后仍未核，普通角色物理COMMIT后重登才按原五字段提供。该保护不靠HTTP第二次读取，也不改原命令。在入口与 onSend 末端复核同人、同链、现有效期限与原命令激活开关；旧授予失效或换一套新授予不能继承旧条目。同案其他有权 Staff 仅能见自己精确链条，不能经空/非空差异辨认别人旧项。PENDING（有无接手均否）、未核、EXPORT、COMPLETE、其它案/家庭不返回；合法范围确证无匹配时 200 空数组/nextCursor:null。当前无效会话 401；无当前 CASE/父授权或核定激活关闭用沿用不泄露的404。非法输入422。已定位属己但来源不全/读取遇可恢复故障503，其他真实内部故障5xx；不把故障变成空或客户端重新办理的凭据。所有情况 private,no-store。
- FR-05 只读不新建业务事实，不触达清理、消息、发送或旧核定写函数，不依赖真实家庭/专业许可。未到真实经营激活条件不能上线办理。现有真实只读资产不足以直接取得对方的申请人详情；本次没有赋予 Staff 读取家庭或原通知正文的权限。
