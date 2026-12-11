# Phase 4 家长重登后查看已确认的下一次主动回访

**阶段**：Specify / Clarify 已收口。Spec Freeze 覆盖本稿的家庭语义、权限和验收终点。

**归属**：现有 Phase 4 家长行动计划和普通随访责任线。

**对账基线**：Main af60173aefcf3540dc4f3cf3181c141ac80b74c9，包含 #370 的实际合入 0feb3d9cccf6197bcc3fa90ab3e6a4ef2db91c43。

## 需求与已交付事实

| 来源 | 本次适用条款 |
| --- | --- |
| [总产品需求](../../Docs/总产品需求.md) §§8.1–8.2、8.6 | 家庭按约定回访，主动回来仍受支持，联系与通知基于真实许可和渠道。 |
| [总体技术架构](../../Docs/总体技术架构.md) §5 及业务授权、Common Core 边界 | 业务事实以 PostgreSQL 为准。服务端按当前身份和数据范围披露。 |
| [V1 产品需求](../../Docs/V1产品需求.md) §§2.9、2.11–2.12，U15，U17 边界，V1-C15/C16/C20/C21/C25/C28 | 生效 Plan 有下次随访或复盘。家长可主动回来。已发生的复盘、约定和取消各按实际情况显示。 |
| [V1 技术设计](../../Docs/V1技术设计.md) §§6.7–6.8、9–11、24–25、28.3–28.4 | 使用原 Case 授权与随访读取入口，以实际 Schedule 为权威。同一确切时点和时区来自持久日程。 |

- [#370](https://github.com/pyxm1618/xiaoshuyin/pull/370) 的 CONTINUE 已将家长本次选择写入同案同版的 Schedule。实际行保存 UTC 瞬时、IANA 时区、Review v2 关联、普通主动返回方式及当前状态。完成回执保存 Review 快照。该快照的 planSnapshot.reviewAt 是原 Plan 约定。
- 已发布的 Case 列表、详情和 [同案回访摘要](https://github.com/pyxm1618/xiaoshuyin/blob/af60173aefcf3540dc4f3cf3181c141ac80b74c9/packages/contracts/src/schemas.ts#L1050-L1065) 只有案内入口，读不到当前 Plan ID 或下次回访时间。已知 Plan ID 可读 [原随访历史](https://github.com/pyxm1618/xiaoshuyin/blob/af60173aefcf3540dc4f3cf3181c141ac80b74c9/packages/contracts/src/caregiver-action-plan-schemas.ts#L247-L259) 的准确 UTC 瞬时和取消状态。时区未进入该合同。Review 历史同样需要已知 Plan ID。
- [#413 的 VOLUNTARY_PAUSE 视图](https://github.com/pyxm1618/xiaoshuyin/blob/6766e1c85c803a3226b90a73d4828da1893d5e47/specs/phase4-caregiver-action-plan/plan-voluntary-plan-pause.md#L13-L31) 面向暂停和恢复资格，当前仍在该 Draft。旧 U17 核对已确认主动返回排期、[切换主案取消](https://github.com/pyxm1618/xiaoshuyin/pull/400#issuecomment-7582993264)和[关案取消](https://github.com/pyxm1618/xiaoshuyin/pull/406)。[通知消费和真实渠道](https://github.com/pyxm1618/xiaoshuyin/blob/af60173aefcf3540dc4f3cf3181c141ac80b74c9/specs/phase4-caregiver-action-plan/contracts/caregiver-execution-feedback.md#L208-L219)沿原责任线。本段只读家长本人已确认的主动回访。

## 冻结的家庭场景

家长完成当前 CASE_OVERALL 复盘并选择 CONTINUE，明确确认下次主动返回的日期、时间和时区。后来以新会话从同一个案返回，只持有 Case ID。经当前授权后，家长可以看见该案仍生效的那一次已确认安排，以及原约定时区。若这次安排已取消，且该取消事实仍有权查看，则显示已取消。其余情况只显示没有可披露的安排。

1. **按需只读。** 复用既有 GET /api/v1/cases/:id/followups 的独立按需视图，凭 Case ID 和当前会话读取一项，保留默认必须传精确 planVersionId 的历史合同。新视图返回当前安排、已取消或无可披露事实。可披露项使用持久行的准确瞬时和 IANA 时区，沿用跟踪方式 USER_INITIATED_RETURN 的语义。显示日期以存储的时区为准，经过约定时间也不能由读取者推定取消、已执行、已发送或已送达。
2. **确切权源。** 在既有 CASE_READ、有效会话、Family／Case 和经核实成年本人管理边界内，核对 Plan 确实由该家长拥有并确认。复用随访历史的当前披露、Goal 基线及实际适用的 Consent／Evidence 规则。在同一授权边界解析唯一当前方案与日程，包括新旧修订关系。只有主案处于 OPEN／EXECUTION、当前方案确为 ACTIVE／CURRENT，且精确日程为 SCHEDULED，才显示为当前安排。日程必须有本案、本人、同版的已结算 CASE_OVERALL v2 CONTINUE 绑定，来源为 CAREGIVER_REVIEW_CONTINUED，节点为 REVIEW。以数据库的 due_at、timezone 和实际 Schedule 状态为准。读取只核当前披露与持久事实，写命令资格按原入口判定。证明缺失、来源受限或候选冲突时不给日期或存在性提示。无权 Case、过期会话与真实读取故障走原错误语义。
3. **真实演进。** 同一方案后来再次完成 CONTINUE 时，只认最新仍有效且可披露的明确约定。方案替换、普通暂停、Safety 中断、切走主案、关案或后来的真实日程会影响当前性。仅在仍能获准读取、且尚未被另一安排取代的真实 CANCELLED 行上显示取消。单凭 Case 或 Plan 不可执行不能推定已取消。切回原案、重登或读取不能重启旧节点。新行已取代旧行后，旧 CONTINUE 不回退为当前安排。此稿的正例只消费已发布的 CONTINUE 来源。初次 Plan 激活、未获准的来源以及 #413 后续恢复所产生的新行，各自保留真实来源和当前性，沿其原合同交付。
4. **零业务写入。** 读回无需重放 COMPLETE，也不生成日程、任务、审计决定、联系许可或发送事实。既有精确 Plan 历史、Review、安排写入、取消和通知责任仍按现行合同运行。

## 验收终点

1. 使用获准合成家庭，经正常激活、OPEN 复盘、CONTINUE 确认一个带 offset 的时点及非默认 IANA 时区。旧 Plan 快照保留不同日期。开启新会话，仅从原 Case 进入，精确读出最新已确认时点和原时区。实际历史 GET 按旧合同工作。用普通 PostgreSQL app role 和真实 HTTP 比较读前读后，业务表与队列没有写入。
2. 经已发布的正常命令重新复盘并约定新节点，验证旧节点取消、新确认取代旧安排。单独核对切回原案与主动关案的真实取消结果及可读历史。普通暂停和恢复已有正式可组合基线时，复核其原取消和不同来源的新节点。缺真实来源时保留相应未验证状态。既有取消行、外部工作及独立方案在 GET 前后逐项相等。
3. 同 Case 缺确定且可披露的安排、只有原激活记录、存在无法判定的候选冲突、当前来源受限，以及权限撤回或会话到期时，按原政策验证没有多披露、误称已取消或提供错误日期。其他 Case、其他 Family、他人方案以及无对应披露资格的合法身份保持原遮蔽。重复 GET 不改变任何业务事实。

## Plan 交接与路径准入

建议在原 followups GET 加严格、显式的当前安排视图。由后续 Plan 定稿 query 和 DTO，保持默认历史 response、原鉴权和缓存约定。正常家长经已授权 Case 回访进入该读视图，既有 Case 摘要与其他 Review 读写继续沿原合同。

路由、服务、Domain、契约已有 Phase 4 的 EXACT 归属。OpenAPI 源及两份生成合同已有包括 Phase 4 的 SHARED 归属。数据库需要新增一个有限的 forward 读投影。现有 [053](https://github.com/pyxm1618/xiaoshuyin/blob/af60173aefcf3540dc4f3cf3181c141ac80b74c9/db/migrations/053_phase4_caregiver_plan_execution.sql#L96-L104) 对 app role 和 PUBLIC 撤销日程表访问，[076 reader](https://github.com/pyxm1618/xiaoshuyin/blob/af60173aefcf3540dc4f3cf3181c141ac80b74c9/db/migrations/076_phase4_caregiver_review_complete.sql#L91-L140) 仅放行需准确 Plan ID、且省略时区和来源的原投影。沿既有 owner、FORCE RLS、同事务授权和旧读取合同做最小只读接口，无需新表、写入者或通用 Plan 目录。

截至本基线，Registry 没有通用迁移归属，现有 076 只授权其历史路径。按 Mode B 继续本 Draft 的 Plan、有限路径准入和独立 Audit 1，待实际准入生效后再做实施。具体迁移编号由后续真实库存和共享窗口决定。本阶段仅交规格。
