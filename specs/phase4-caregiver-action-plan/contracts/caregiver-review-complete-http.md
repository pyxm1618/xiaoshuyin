# T007 Complete｜有界 transport 合同

## 请求与版本

- 仍使用 `POST /api/v1/cases/{id}/reviews` 及既有 operationId、If-Match、Idempotency-Key。OPEN 的既有 schema 完全保留。COMPLETE 的三个严格分支共用原 total YAML 的 `operation: COMPLETE`、`planVersionId`、`review: {id,version}`、`requestedNextAction`、非空 `rationale`、`sourceRefs`；`review.version` 作为准确版本，服务端仅可从开放修订消费。沿用原合同的四类 `sourceRefs`：ASSERTION、OBSERVATION、DIALOGUE_MESSAGE、CHECKIN。所有分支拒绝额外字段、伪造 target、owner、proof、phase、status。
- CONTINUE 分支另要求唯一的 `nextReview: {dueAt,timezone}`，dueAt 使用与现有 Review 日期一致的完整 RFC 3339 instant，持久化 UTC，timezone 为数据库可验证的 IANA 时区。本人在明确确认下一节点以后发出提交，服务器绑定 exact actor / Case / Plan / Review 到本次持久节点，使用可信 DB 时钟验证时间尚未经过并适用已批准的规则。明确支持合法 DST 时区和时间；不存在/歧义的本地时间不得由服务猜测。适用 `USER_INITIATED_RETURN`，不接收渠道或提醒授权。ADJUST_PLAN/REASSESS 严格禁止该字段。原 total YAML 缺节点字段，这是为既有产品 §2.9 和技术 §6.7/§24 的必要 transport 增量。
- 来源是已有 CASE_OVERALL 允许的作用域引用。原来源类型、载荷和并列证据含义保持不变。每个依据必须可授权使用，专业结论和动作依据由实际受保护 owner 证明。

## 响应

| 操作 | 精确分支 |
| --- | --- |
| OPEN 200 | 原 `CaregiverReviewOpenView` 原样，`version=1`、NOT_ASSESSED、`nextAction=null`、`completionBasis=null`。 |
| COMPLETE 200 | Strict `CaregiverReviewCompletedView`。字段集等于原 OpenView 加 `completedAt`、减去专属于机械 OPEN 的 `assessmentStatus`。复用同名的 id/Case/Goal/Plan/Formulation、execution/source/时间类型；`version=2`，`nextAction` 只能为已实际执行的三个动作之一，`completionBasis` 为原总合同的 strict `{rationale,sourceRefs}` 或依当前披露权为 null。初次成功可披露已确认依据。benefits/adverse/protective 按实际已核验严格引用数组，取消只施于 OpenView 的 maxItems=0。uncertainty 为原类型的字符串数组，仅提供实际未知，不强制写入 NOT_ASSESSED。保存时点与依据，独立结果不可冒充 Outcome。 |
| GET 200 | 严格 query 按 `planVersionId`，只新增可选 `view=FULL_HISTORY`。缺省返回原 `CaregiverReviewCollection`，仅包含按原合同投影的 OPEN 修订。显式 FULL_HISTORY 返回同样的外层 `{planVersionId,items}`，items 为按 openedAt/id/version 排序的 strict discriminated union，`version=1` 为原机械快照，`version=2` 为完成修订。保留原 operationId、ETag 及权限检查。只需完整复盘的消费者显式选择新版本视图；无新 route。新增参数不是访问凭据，错误值或重复参数维持 422。 |
| 失败 | 保留原公开 401、非枚举 404、422、500 及所有 OPEN 的 409 code。COMPLETE 409 在原枚举基础上准入已存在于 domain decision 的 `REVIEW_EVIDENCE_UNVERIFIED`、`REVIEW_EVIDENCE_BLOCKED`、`PLAN_NOT_CURRENT`，及准确完成状态的 `REVIEW_ALREADY_COMPLETE`。专业证据、下一节点或受影响消费的 Owner 不可用归 REVIEW_EVIDENCE_UNVERIFIED。已验证的当前阻断或证实不支持动作归 REVIEW_EVIDENCE_BLOCKED。Case 非 OPEN/不匹配按原合同，未知技术状态保持真实错误。 |

授权先于重放及可见结果。历史快照统一尊重当前来源披露；完成理由独立不可披露时按总合同只投影 null。若不返回整个记录方能避免间接披露，沿既有 404。外层当前 ETag 与版本中历史的 caseVersion 不混用。CONTINUE 实际节点用现有 exact Follow-ups 读取与实库效果交叉验收。校验 strict Zod 和 OpenAPI 同步产物、不同 operation/nextAction 的字段约束、完整响应兼容与越权分支。
