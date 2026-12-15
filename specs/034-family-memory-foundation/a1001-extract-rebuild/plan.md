# Slice 34 · 领取边界差额

## Upstream Traceability

[本段规格](spec.md) FR-B3-1–3，沿 [090 首段](../a1001-queue-stage1/plan.md) 和 [095 清理](../a1001-cleanup/plan.md)。基线 dc60e6be41fff3cfe0ada507a16d3d0f70f8fcea。

## Summary

095 的专属资格、队列策略和提交触发器仅允许 CLEANUP。090 的生产者检查使用家长会话与来源内容，不能授给消费身份。需要独立追加迁移及原 031 Worker 的独立入口，保留原 090 单一分区与原键。

## Technical Baseline

沿用 PostgreSQL 18、pg-boss 12.40.0、现有 Drizzle 单连接事务及 031 工作区。仅隔离库人工调用一次，不加新队列、状态机、依赖或环境变量。

## Constitution Check

只验证技术领取与拒绝。不得设置家长会话、借用 095 或 097 身份，禁止用队列持有权代替来源和用途授权。原受限读取和 099 停用规则保持有效。无权判明范围时不暴露对象存在性。

## Project Structure

Mode B 第一阶段只提议下列两个 EXACT。104 暂排在 103 之后，须由唯一窗口确认编号及实际全量前驱。占用时退回核定，禁止自行抢号、改历史迁移或先启动迁移。

| 单写者 | 提议路径 |
| --- | --- |
| 034-family-memory-foundation | `db/migrations/104_family_memory_a1001_attempt.sql` |
| 031-ai-task-runtime-foundation | `apps/server/api/src/worker/family-memory-a1001-attempt.ts` |

仅在两个路径实际生效及实施授权后分别绑定。测试沿用 tests/db/family-memory-queue.test.ts、tests/integration/family-memory-queue.test.ts，按需补 tests/db/migration-atomicity.test.ts 与既有 G1 库存。

## Design

1. 034 在固定搜索路径、默认无权的受控数据库接点校验真实服务登录及登记 OID、有效期、撤回、无提权和无角色继承、技术合成范围、精确 job、key 和种类。与清理身份互斥。只给最小元数据和领取权限，限制现有分区的行、列和状态边，禁止修改载荷、跨种类读取或直接完成。数据库提交守卫拒绝本段 active 领取的持久化及任何伪完成。无自动分派或初始授权。
2. 原 031 入口在一条连接、一次事务中沿原生 pg-boss fetch 至多一项。只认原分区已到期、可领状态及原三字段载荷 kind、eventId、assertionId。领取前过滤，领取后锁定并复核 job.id、singleton_key、retry_count、started_on 和当次事务。沿原来源锁序，有界等待，锁冲突不当成没有工作。
3. 对照 090 已提交事件、家庭、个案、账号、报告人、目标、A1001 场景包版本、修订、输出引用和当前断言。沿用精确键函数及政策窗口，不调用需正文的生产者判定，不以当前事务 xmin 重演原事务失效。REBUILD 必须能核对原前驱及同作用域已失效代和来源链接，缺失、多解均拒绝。EXTRACT 不从无前驱推定。过期、冲突、被替换、Safety、授权或同意失效、099 停用或删除命中均中止；无法从获准元数据证明则保持拒绝，不增正文读取。锁后和返回前均按数据库时间复核。
4. 无后续执行许可时显式回滚本次领取并保留原作业。仅确认回滚后报告受阻。无可见作业与失败分开，提交或回滚结果未知须报错，不补发。不得写入候选、Memory、链接、提取完成证明或重置既有清除时钟。

## Verification Plan

按 [任务](tasks.md) 通过实际合成业务命令、受限服务身份和独立连接验证。保留不含正文的原始证据。两种作业均须观察事务内真实领取、竞争者无法重复领取以及回滚后可重新合法尝试。

## Rollback / Recovery

停止调用并撤销独立服务权限，未完成作业按原语义保留。不得删除队列、回写旧版本或以部署重试代替当前授权。
