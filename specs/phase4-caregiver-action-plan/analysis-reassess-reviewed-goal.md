# T007 增量交叉分析 · 3ae6eecf

## A1 · RG02 / T1 准确身份可独立核实

旧规格 2ecf5a647e120ae4f8372cb6911eca723c2746be 的因果要求未通过。A3000 在 family-alliance-semantics.ts:118 排除结构化来源，094:38 不含该节点。040:130–175 仅在 CURRENT 转换时记录原依赖，未绑定继任或 OPEN。若先独立传播再同题更正，最后也会兼有替代、投影和目标审计。新版取消归因要求，不据这些记录推断原因。

026:63、105 与 045:6 约束逻辑版本、同案唯一 ACTIVE 和复合引用。[076](../../db/migrations/076_phase4_caregiver_review_complete.sql#L363) 先锁定准确行，不按 review_state 过滤。913–925 再核本人保存确认及当前有效性，读取的 goal.id 即锁定行的存储身份。服务 caregiver-action-plan.ts:2322、2375–2376、2414 绑定 targets 和 currentValidity，076:928 重算核等。故目标已待复核时即使不在集合内仍能可靠确认身份。CURRENT 分支保持精确写入。检查 077–100 未发现覆盖该提交、预锁、目标集合、传播、结算函数。实施时对真实前驱再核一次。

## A2 · RG03 / T3 消费者与并发

[076](../../db/migrations/076_phase4_caregiver_review_complete.sql#L286) 286–324 按实际 CURRENT 集合选取，336–377 预锁，913–925 已独立核目标和签名有效性，948–952 额外强制 GOAL 在集合。799–855 重算并逐项检查写入，1023–1064 延迟核历史、Case、回执及完成审计。集合两次一致无法发现从起点即缺的必需项，例如 JOB 通过内连接得到，结算中创建作业的专门检查限 CONTINUE。需区分合法历史终态与缺失的应处理作业，核对必需干预、任务、日程版本和作业身份。[100](../../db/migrations/100_caregiver_followup_dispatch.sql#L128) 领取后已有 intent 与 attempt，179 起依日程状态复核。不能将取消作业等同于已处理所有领取状态。须验证双方先后及回滚，不扩大到独立场景。

[完成服务](../../apps/server/api/src/services/caregiver-action-plan.ts#L2296) 先处理异载荷与原历史权限，再核 v2 和回执摘要并重新披露。新写入才核 Case、规则和预锁。保留该顺序，重放不再触发更正查因或重复传播。T3 按日程、修订及作业身份独立建立预期，分别断言合法终态、领取中后续守门和必写项故障回滚。未验证并发结果，不提前认定原机制缺陷。

## 覆盖与证据

RG01–04 对应计划 1–4 与 T1–5，验收三组均有落点。既有 tests/db/phase4-caregiver-review-complete.test.ts、tests/integration/phase4-caregiver-review-complete.test.ts 在 scripts/g1-case-inventory.json 第 2361、5996 行登记，复用 tests/support/caregiver-review-complete-fixture.ts。测试不在生产归属表增列。未改测试或库存。

复核本地 scene2.log 第 10–31 行及 scene370.test.ts 第 9–18 行，配套 scene370.ts 第 270–278 行表明 retract 在此指提交 NO。两组历史均 200，提交依次 200、409。仅复核既有证据，未重跑，未以该日志独立确认数据库内部异常名或撤同意对照。
