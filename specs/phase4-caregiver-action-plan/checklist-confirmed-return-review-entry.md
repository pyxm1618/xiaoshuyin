# Phase 4 家长重登找回方案、进入复盘｜Checklist

勾选代表[当前方案规格](spec-initial-active-plan-return.md)与[已约回访复盘规格](spec-confirmed-return-review-entry.md)在规划中已有可检查的落点。实施证据在 Tasks 取得。

- [x] 初次激活后仅凭原 Case ID 能找回该唯一本人 Plan 及实际物化任务，再用现有授权读取同一 Plan。可见的空任务或反馈有真实含义。
- [x] 当前任务的身份、实际状态和反馈来源各自有权源。可披露但需要复核的同版任务带 `NEEDS_REVIEW`。Case 或 Plan 当前性丧失时，当前查询返回严格空态，历史通过原精确查询读取。
- [x] 本人注销后重新登录，仅凭同一 Case ID 可读本次可见安排及原 OPEN 必需参数。
- [x] 可见日期、时区、Plan ID 来自同一真实 Schedule，ETag 来自同一受锁 Case。区分 `DUE`、`MANUAL`、已取消、无可见目标与真正读取异常。
- [x] 权限按本人、Case、当前主案、Plan、Goal／Review 来源、Consent 及 Safety 对账，默认历史、原回访与新视图各有严格合同。
- [x] GET 只读有逐行对账的验收。用户主动 OPEN、并发和重放均使用现有命令与幂等检查。已经开启且当前仍有读取权限时走既有入口。
- [x] 初次激活、暂停恢复、切换主案和更换计划由各自持久事实决定。已取消或已替换的 CONTINUE 返回入口空态。
- [x] 已确认 Mode A 的现有路由、服务、Zod、Domain 和共享生成路径归属。测试以常规产品命令和真实隔离 app-role PostgreSQL/TCP 提供证据。
