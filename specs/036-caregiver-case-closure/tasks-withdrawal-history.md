# Tasks · Slice 36 本人主动结案历史核对

**输入** [冻结规格](spec-withdrawal-history.md)、[Plan](plan-withdrawal-history.md)、[Checklist](checklist-withdrawal-history.md)、[单操作合同](contracts/withdrawal-history-api.openapi.yaml)。
**门禁** Mode B PR 1 经受保护 Main 验证并取得 Owner 对本范围的开发授权后，开始 PR 2。以下为待实施任务。

## A · 合同与先行失败测试

- [ ] TWH01 [REQ:U16 V1-C11/C20/C23/C27 FR-WH-01/02/03 AS-WH-01/02] 锁定新 GET 的单操作合同和原四操作的对照，先以真实 TCP 验证新会话、历史正例、404 遮蔽及旧回执；建立 083 已提交记录、086 迁移后仍保留旧记录的证据夹具。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/openapi-cases.test.ts tests/integration/case-caregiver-closure.test.ts；记录未实现时的预期失败，保留原成功与负例]
- [ ] TWH02 [REQ:U16 V1-C03/C20/C21/C23/C27 FR-WH-01/02/03 AS-WH-01/02] 先建立真库授权、来源和时序用例。覆盖别家、普通成员、孩子、仅 Staff、已登出或过期、无管理权、缺失/未生效/不可核实的成人资料、仍有现行读权但非原 Account；覆盖不存在/无效 ID、OPEN、WAITING、LOST_CONTACT、暂停、旧案无事件、错 Case/理由/版本以及重复符合候选和真实查询错误。对现有写入口无法生成的状态只在隔离夹具中造数。 [VERIFY:bunx vitest run --allowOnly=false tests/db/case-caregiver-closure.test.ts tests/integration/case-caregiver-closure.test.ts；runtime role、真实第二连接锁屏障和查询错误、无事实 404 逐字节一致、完整性与查询失败脱敏 500、失效会话 401]

## B · 最小实现和合成运行验收

- [ ] TWH03 [REQ:U16 V1-C03/C11/C13/C18/C20/C21/C23 FR-WH-01/02/03 AS-WH-01/02] 在核实已生效的已准入文件内实现领域 Case 事件/本人资料读取、已授权同案事务及 036 GET。使用实际数据库时钟、资料非阻塞共享锁和现有释放检查。只返回原事实三个字段。 [VERIFY:TWH01/TWH02 全部实际通过；与实际 Postgres 行、原结案即时回执、更新较晚的 Case 及未知 Outcome 对照；失权、过期、资料冲突、提交后释放门槛和原写路径先后顺序有证据]
- [ ] TWH04 [REQ:U16 U20 V1-C13/C14/C23 FR-WH-02/03 AS-WH-03] 使用现行 085 TCP 命令从闭案 A 创建 B，分别重读 A 和 B。快照实际两案业务行、Closure、事件、审计、幂等命令及调度/job 的前后值。验证 A 原事实与 B 404，且无资格、写入或旧工作生成。保持列表、详情、普通回访及关案原行为。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/case-recurrence.test.ts tests/integration/case-caregiver-closure.test.ts tests/integration/cases-read.test.ts tests/integration/case-return-read.test.ts tests/db/case-return-read.test.ts；记录实际 A/B 前后差量与原行为对照]
- [ ] TWH05 [REQ:U16 V1-C20/C21/C23/C27 FR-WH-03 AS-WH-01/02/03] 使用现行合同检查、OpenAPI 装配与生成流程，严格比对本操作完整参数、Bearer、状态、错误和缓存头，核验原四项操作及共享各方的生成合同。记录唯一实施 change-binding，刷新所涉 G1 用例身份和文件散列。 [VERIFY:bun run openapi:generate；bun run openapi:check；bunx vitest run --allowOnly=false tests/integration/openapi-cases.test.ts；node scripts/update-g1-case-inventory.mjs 后审查差量；生成两件的可重复输出和精确对比]

## C · 技术交付

- [ ] TWH06 [REQ:U16 U20 V1-C11/C13/C14/C18/C20/C21/C23/C27 V1-X04 AS-WH-01/02/03] 回读 Authority 和冻结规格，核对实际 Main 权属、已合入的共享候选、实现路径及验收证据。形成准确候选证据并交新 Independent Audit AI。 [VERIFY:bun run typecheck；bun run guard:static；bun run verify-all；正式六项 CI 和两片 G1；tests/evidence/case-caregiver-withdrawal-history.json；Head/Base/merge-base/Tree/CI checkout/run/attempt、独立 Audit 2、Owner 决定及合入后的 Main 验证]

## Dependencies & Execution Order

准入生效、Owner 开发授权 → TWH01/TWH02 → TWH03 → TWH04/TWH05 → TWH06。隔离夹具、验证和现有 083/085/086 同案依赖可按原范围独立推进。共享生成、契约检查和 G1 输入在协调窗口对实质合流后的 Head 重新核验。

## Completion Contract

通过真实 TCP／PostgreSQL、正常 runtime role、完整合同与当前候选的运行证据确认技术交付。按[仓库阶段规则](../../.specify/README.md#delivery-task-registration-and-release)单独记录任务证据登记与生产批准。
