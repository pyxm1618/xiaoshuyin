# Slice 34 Group B 第一段实施规划

## Upstream Traceability

Phase 5。实施范围由 [本段冻结规格](spec.md) B1-01–05 与 [原冻结任务](../tasks.md) T3411–14 确定。承接 V1-D01、V1-C20–23、V1-C27–28、V1-C31–33，V1 技术设计 §§7.0、14.3–14.5、25、29.5–29.6、30，以及原 FR-003/004/007–012、AS-04–07、SC-003/004 的本段部分。[Authority Blob](../../../.specify/authority-inputs.json) · [Spec Freeze 和 012 回签](https://github.com/pyxm1618/xiaoshuyin/pull/427#issuecomment-7638629782)

## Summary

012 交付实际 A1001 完成事件和同事务接缝。034 在隔离合成数据库装配专用生产者，核对本次睡眠影响 Assertion，按需使精确前驱的 Memory 版本失效，并使用真实 pg-boss 入队。两席各写所属路径，共用一个实施 PR。默认应用继续使用原 A1001 命令与回执。

## Technical Baseline

TypeScript、Fastify、PostgreSQL 18、现有 Drizzle 事务助手、已锁定的 pg-boss 12.40.0 和迁移 052 的 `pgboss` schema。复用 Group A 078/082 的作用域、政策、Memory 版本和来源链接。验收使用可丢弃本地数据库与实际 `xiaoshuyin_app`。本段无需新增依赖、环境变量或部署装配。[Group A 交付](https://github.com/pyxm1618/xiaoshuyin/pull/387)

## Constitution Check

- [x] 原 A1001、01002/01003、A2003 流程及已发布 API、Evidence 与 008 归属保留。
- [x] 正常提交、阻断、回执重放、未知、并发、用途失效和真实写失败各有明确验收。
- [x] 真实 012/003 业务写、010 策略、RLS、原身份及来源在同一事务校验。Guardian 与 01004 同意各按现有用途生效。
- [x] 本段止于生产者。真实家庭处理、披露、导出、权益删除和恢复、正式 Worker、模型、嵌入与检索依各自现行门禁。

## Design

### 012 交付两处已完成事件

1. 仅隔离装配从服务内部给 `completeDigitalUseNodeResponse` 提供 A1001 生产者。该分支复用 `withDrizzleRlsTransaction`，同一回调的原 `PoolClient` 承载现有授权、003、008、节点状态、审计和 `runIdempotentCommandInTransaction`，同一 Drizzle 句柄经 `fromDrizzle(tx, sql)` 承载 pg-boss。维持 READ COMMITTED、一次 checkout 和原锁序。默认 HTTP 路由、其他节点、专业内容装配和幂等散列保持原路径。测试以实际身份和 RLS 准备 Case 及节点，直接调用这条原命令装配生产者；另用默认 HTTP 路径验证兼容。
2. 012 在 `insertDigitalUseNodeCompletedEvent` 用该笔 INSERT 返回 `case_events.id`。接缝在原幂等回调的两处成功路径，仅当 A1001 已写成 `COMPLETED`，绑定实际 Family、Case、actor、当前目标、事件 ID、包/节点修订及本次 `outputRefs`。常规路径含首次和原评估内更正，在原审计与适用的 `advanceHeldIntegratedTriageAfterCorrection` 完成后调用。转 A2003 按原 003 来源写、008 接续及 Case/Compliance、A1001/held 锁序，以第一笔 A1001 事件为准，在原 held 事件及审计完成后调用。起评、BLOCKED 和原回执不调用接缝。原幂等助手在同一事务保存回执。

[常规路径](https://github.com/pyxm1618/xiaoshuyin/blob/0936da22c0b6a08b42bef76d7ac9b20ae168c1b3/apps/server/api/src/services/digital-use-node-response.ts#L1624-L1656) · [转 A2003 路径](https://github.com/pyxm1618/xiaoshuyin/blob/0936da22c0b6a08b42bef76d7ac9b20ae168c1b3/apps/server/api/src/services/digital-use-node-response.ts#L831-L1008) · [同 client 接缝](https://github.com/pyxm1618/xiaoshuyin/blob/0936da22c0b6a08b42bef76d7ac9b20ae168c1b3/apps/server/api/src/db/drizzle-tx.ts#L201-L252)

### 034 同事务失效与入队

1. 测试后端只为已创建的可丢弃库明确绑定合成成年报告人及同案虚构目标。沿用真实 `FAMILY_MANAGEMENT` 和原 A1001 Case、Compliance、Safety 及目标检查，并在受限数据库操作中复核 078 的 actor 和当前 A-TECH-v1 策略。请求字段、测试 ID、现有业务 Consent、回执或布尔开关均无授予用途效力。先确认获准范围、真实事件、当前场景和本次输出关系，只在这些输出中核验唯一精确的 `DUA:v1:a1001.impact.sleep:` Assertion，保留原报告、来源与未知语义。沿 012 原锁序，受影响的来源行在 Memory 代之前取得，精确来源补锁采用既有 NOWAIT 或同等有界失败，按 Group A 的数据库当前时间在锁后复核。已核定写入所需的锁、当前性或许可失效时整笔失败，遵循原命令的重试方式。
2. 用新 Assertion 的实际 `supersedes_id` 精确关联 `memory_source_links`。只写仍为 `CURRENT` 且确实引用该前驱的版本，按 Family、Case、报告人、目标及 Memory 代限定，保留来源链接、已 `PURGED` 状态和无关代。003 现有依赖传播继续由原 owner 完成。原 Group A 读取和旧输入当前性围栏继续生效；现行直接 admission 无法从已持久失效的版本建立后继。此段止于失效与队列记录，后续正式重建需自己的获准后继写入。

| 经同事务核定的来源 | 队列动作 |
| --- | --- |
| 已知 `true` 或 `false`，无本次失效的旧代 | 一项 `EXTRACT`。 |
| 已知，确实失效了精确旧代 | 一项 `REBUILD`，由本次来源定位受影响旧代。 |
| `UNKNOWN`、`NOT_COLLECTED`、`DECLINED` 或 `NOT_APPLICABLE`，确实失效了精确旧代 | 一项 `CLEANUP`，只安排旧代清理。 |
| 未知类且无受影响旧代；重复回执、其他节点或字段、阻断、未获准作用域 | 零新 job。原回执按现有 012 授权和幂等合同返回。 |

3. 090 复用现存 `pgboss` schema，注册独立 `family-memory-a1001` 分区，安装范围收紧的条件失效与等价性检查。参考 052 的分区小权限与队列事务方式。默认 app 角色没有本段操作权；列级 INSERT、`RETURNING` 的 ID 读取、专用队列元数据和受限命令执行权限只在隔离装配给真实 app 角色开启。专用分区写入策略校验作用域与闭集负载。受限 SQL 固定搜索路径，无跨队列权限、Memory 全表 DML、消费、管理或生产接线。原 caregiver 队列和权限继续按 052。
4. Job 最小负载为 `{kind,eventId,assertionId}`。Assertion 不可变主键及事件中的包/节点修订提供版本依据，当前作用域和精确前驱从同库记录取得。稳定 key 绑定真实事件、来源版本、完整核定作用域及 kind。生产者只通过当前 adapter 调用 `send()`，关掉迁移、调度、通知和消费。`null` 时同一事务在专用分区核对等价 job 的稳定身份、精确负载和实际入队状态，只返回是否等价。无法证明等价、冲突或实际 SQL 错误时整笔失败。已提交后，隔离队列故障保留原回执及业务。旧 job 输入经当前性检查保持不可用。

## Project Structure

| 责任人 | 计划路径与归属 |
| --- | --- |
| 012 开发 | `apps/server/api/src/services/digital-use-node-response.ts` 为已有 012 EXACT；`packages/domain/src/scene-runtime-repository.ts` 为已有 012/013/016 SHARED EXACT。本次由 012 绑定这两条路径。 |
| 034 开发 | 两个新增 034 EXACT，`apps/server/api/src/db/family-memory-queue.ts` 和 `db/migrations/090_family_memory_a1001_queue.sql`。 |
| 共同验收 | `tests/db/family-memory-queue.test.ts`、`tests/integration/family-memory-queue.test.ts` 复用 034 隔离库、技术策略和真实 012 来源装配。按既有门禁刷新新增/变动用例的 G1 清单。一个实施 PR 与一个 change-binding manifest，分别以 `specs/012-digital-use-assessment-runtime` 和 `specs/034-family-memory-foundation` 绑定各自的净生产路径。 |

Mode B PR 1 只含规划与上述两个准入。正式 Main 准入及明确 Owner 开发授权后开始实施。089 由 #426 留给 038，生产路径无重叠；090 的实施合入前验证 089 已实体落在 Main，并在该序列验证升级与全量回归。两个实际实施 PR 各自负责本域。[089 规格冻结](https://github.com/pyxm1618/xiaoshuyin/pull/426#issuecomment-7638603072)

## Verification Plan

| 条款 | 实施证据 |
| --- | --- |
| B1-01/02/03 三条成功路径 | `bunx vitest run --allowOnly=false tests/db/family-memory-queue.test.ts tests/integration/family-memory-queue.test.ts`。从第二连接读 Assertion、审计、A1001 事件、Memory 更新、pg-boss job 与 `idempotency_keys`，以行事务标识和提交前后可见性证明同笔。两条更正沿原 012 门禁，令另一直接影响待核实以保留合法更正并可通过 Group A 实际写/读 KNOWN 睡眠旧代。单验 A2003 的 held 事件、睡眠真假、其他字段及异案。 |
| B1-03/04/05 范围、回滚与重放 | 同一套件验证未知无旧代零 job、有旧代仅 CLEANUP，两连接先后、同键回执与旧输入拦截。分别在真实失效写和队列写处制造数据库失败，读回节点、源、Memory 版本、审计、事件、job、回执都无半提交，并覆盖 A2003 的原 Case/008 接续。解除隔离故障后同键合法成功。核对策略失效后真实读、旧输入与历史回执。默认路由在缺装配或独立队列不可用时仍正常提交。 |
| B1-05 提交后失败与最小权限 | 同一套件从真实 job 表观测等价冲突及提交后失败状态，使用隔离测试控制实际状态，无正式 Worker。已提交的业务与回执保留。检查正文/凭据无进入负载，默认角色未获准，隔离角色不能访问别案任务、异队列、管理或消费。 |
| 012 和 Group A 兼容、迁移及全量 | `bunx vitest run --allowOnly=false tests/integration/digital-use-vertical-convergence.test.ts tests/integration/digital-use-canonical-no-model.test.ts tests/integration/family-memory.test.ts tests/db/phase4-caregiver-followup-queue.test.ts`，通过隔离 PG 的 `bun run db:migrate`、`bun run db:evidence`、`bun run verify-all`、含 089 的 fresh/upgrade 与六项正式 CI。012 可在同一隔离库复测 #399 W-02/08/09 本人明确意向写入后重读，沿原验收和归属。[#399 独审](https://github.com/pyxm1618/xiaoshuyin/pull/399#issuecomment-7581424230) |

## Rollback / Recovery

沿迁移 runner 的原子执行，物理迁移向前追加。隔离故障可停装配，业务与回执按各自提交的实际结果核验。原 052/078/082 与家庭资料、权益及恢复继续沿原合同。
