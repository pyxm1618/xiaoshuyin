# 038 原办理人重登查找待核申请

Phase 5，U18，承接 [Spec](spec.md) 的四份依据和 V1-C20/C21/C27/C28/C31/C33/C34/C35。Mode B。27d0dbf1 已授权 038 的 data-request-schemas.ts、领域、服务与路由 data-requests.ts 和 packages/generated/openapi.{json,d.ts}。PR1 仅新增 db/migrations/111_data_rights_staff_own_pending_scope.sql 的 EXACT 归属。PR2 前确认主线准入生效、编号无冲突、Owner 授权。保留 092、099 和 #464 独立工作。

1. FR-01 在 StaffDataRequestListQuery 严格增加可选字面量 MY_CLAIMED_PENDING_SCOPE。listStaffCaseDataRequests 逐层传递，缺省调用旧查询，拒绝重复、空、未知选择和额外参数。保留 401/404/422/503/500 错误及私有禁缓存。由原定义生成正式双件。
2. FR-02 在 111 独立新增 app.list_staff_own_pending_scope，沿用 092 列表参数、结果、固定 search_path、执行角色和 RLS 上下文。撤销 PUBLIC 执行，仅给原应用角色执行权，无新表权限。前后复核 staff_data_rights_scope 及原 assignment、parent。按 family_id、case_id 及 099 核定行的四项原链等值过滤，只取 DELETE + OWN_DIALOGUE_MESSAGE + PENDING + scope_review_claimed_at 非空 + verified_at 为空。领域层用固定参数化调用。每页沿用 executeStaffDataRights 的会话、授权及响应前独立复核。
3. FR-03 复用微秒时间与 id 二元严格小于游标、双降序取 51 发 50，下一页从第 50 项之后开始。游标不参与身份或视图选择。沿用 StaffDataRequestList 四字段和 nextCursor。无写入或锁定领取，核定仍由独立 verify-scope 按当时权限执行。发布前用隔离 PG18 和应用角色逐条核对 [验收](spec.md)，不外发。
