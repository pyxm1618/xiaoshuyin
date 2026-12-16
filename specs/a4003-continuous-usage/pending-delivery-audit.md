# A4003 · 已创建提醒内部读取的有限 Audit 1

**有限 PASS，冻结差额第 1 项。** 在 Main `dc60e6be41fff3cfe0ada507a16d3d0f70f8fcea` 核对原 014 的 V1-C43、UMR-003/004 与 T002/T004。继承原 046 计量和 061 时段结果。仅在原服务内补跨时段枚举，可按 Mode A 接续。Owner 本轮授权有限剩余核查与已具备条件的开发，不构成对计时推断、合规或发布的认可。

| 已核工件 | Git Blob |
| --- | --- |
| spec.md | ff3d0ff86eda79adaf5f207496b710dc7409c5cf |
| plan.md | a8b2d0a26f0a5204b7f3107170aeda1c041982d9 |
| checklist.md | 909c771785a99e870ae1780459ef6dcbcfbc390b |
| tasks.md | 00b0a64382695e80524af851f9237c73f401b45c |
| pending-delivery-delta.md | 0ecd2ea6e5f21ce7501bb981b6b7421caad3a03f |

## 可实施边界

1. 原登记 `a4003-verified-usage-storage` 精确覆盖 `apps/server/api/src/services/a4003-usage-storage.ts`，仅由 `a4003-continuous-usage` 写入。沿原服务的本人身份、FAMILY_MANAGEMENT、READ COMMITTED、服务端确定的适用性上下文与 lockUsageScope。若另取时段锁须在本人和上下文锁之后。两表均保留 FORCE RLS 和原 SELECT 权限。该内部读不代表当前会话已获准向外披露。
2. 以 046 创建事实为基准，按 person_id、policy_applicability_context、episode_id 同时匹配 061，含当前及结束时段。046 无匹配时明确报告未核或拒绝完整性结论，不收养、不静默丢弃。无当前时段也可有旧提醒。不能从创建推断收到、已显示或真实待显示数量。
3. 同一受保护读取范围内按 created_at、episode_id、milestone 最早优先，每批最多 20。完整保留 PostgreSQL 微秒及同刻次序，续读须绑定当前本人和上下文，不能跨授权复用。跨事务变更后重新核对，不从单页推断全集。无新持久写入、无租约或计时。既有单时段返回值与命令语义不变。

## 增量验收

沿 `tests/db/a4003-usage-episode-delivery.test.ts` 检查跨时段、结束后无当前时段、旧孤立事实、同刻及同毫秒不同微秒跨页、重登及其他人和上下文隔离、锁等待后读取、回滚与前后时段/观察/提醒不变。同步 G1 对应库存及必要绑定。运行上述 PG18 用例和原 `tests/db/a4003-usage-storage.test.ts`，按项目执行治理、正式 CI 与独立 Audit 2。本次仅审核规划，尚未运行实现验收。

第 2–4 项涉及新投递事实、租约、ACK、HTTP 或真实客户端，未获本次冻结。原待决计时边界不作默认采纳。REQUIRED 继续 HOLD。不得把内部读计为 T002、T004、T005–T007 或 FE-011 交付。
