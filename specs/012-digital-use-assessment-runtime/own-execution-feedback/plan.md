# 012 · A4011 本人执行反馈实施计划

## Upstream Traceability

[规格](spec.md) Blob `c0dc77f1243c68206af6cf32658914e7c2207c99`，FR-1–5。Phase 2，Mode B。基线 `a0f59372ebeef2f253662607297eb49b5385cbfc`。本轮仅申请有限准入。独立 Audit 1、Planning Freeze、Owner 合入且 Main 验证及实施授权生效后再执行。

## Summary and Technical Baseline

复用 Fastify、Zod、原节点 POST、同一事务的授权和精确版本判定、PostgreSQL 18 及既有幂等回执。017 的 SUPPORT_LOG 进入家庭场景且可供 A5002 消费。054 第 19 行要求精确 Plan 及作者，A4011 的签约版本不是行动计划。两者均不能代存本人私有正文。复用原合约及场景权威，仅增窄存储，不新建业务引擎或运行依赖。

## Constitution Check

- [x] 保留编号、原确认主体、A4012 双触发和双签规则，不让反馈改变进度。
- [x] 作者由当前登录身份确认。正文不作为家庭事实、孩子回答或专业评价。不扩大原版本历史可见性。
- [x] 使用真实主线规则和实库验收。正式数据用途、保留与清除仍按 §34 及现有资料权利规则核定，隔离验证不构成真实开放许可。

## Design

### 权限和同事务顺序

Bearer 验签、Account/Person 当前绑定、账户状态、epoch、会话到期、当前家庭、家长当前管理权限、签约家长本人、同案目标均由服务端取证。写走原 CASE_RESPOND_ASSESSMENT_SCENE，读走 CASE_READ_ASSESSMENT_SCENE。复用原 DIGITAL_USE_NODE_RESPONSE 的事务幂等顺序，先取得命令锁再按 Family → Case → A4011 节点 → 精确 ACTIVE 合约及实际参与、依赖顺序核验。原读写调用处的锁和校验只取一次，避免倒序。重放不重新执行写入，仍复核本人和当前执行资格。持锁期间按现有生命周期和原 A4011 执行语义复查主案、当前 Case 版本、节点可达和版本、Package、解决方案阶段、问题梳理、双签、目标及有效参与、Consent、Compliance、Safety、依赖、CURRENT、EXECUTABLE。使用事务内接缝，不读上次 GET 的布尔值。写提交和读取释放前按 DB 时钟重验期限。失去授权不得返回原成功或正文。

### Data and Migration Impact

唯一新增 `db/migrations/098_a4011_own_execution_feedback.sql`。097 是真实前驱，待前驱确定后按 096 → 097 → 098 验证。不得创建占位迁移，不能跳过 097 入 Main。一个私有表 `app.a4011_own_execution_feedback` 保存 UUIDv7、Family/Case、作者 Account/Person、精确合约行 ID 与整数版本、原键字节、正文、DB 时间。同案组合外键加写入时同一合约行的 ID、version、Family、Case、家长签名及孩子参与联合核验。原合约行不变。按作者和原键字节唯一，按本人、版本、记录时间和 ID 索引。禁止更新、移绑或因换版删除历史。专表强制 RLS，撤销 PUBLIC 和普通角色直接访问，限定定义者函数、固定 search_path 与精确 EXECUTE，禁止任意作者、跨家庭、跨用途、批量或旧版读取。数据库独立核实当前身份、管理成员、Case、当前合约、双签、有效参与和精确版本。不得将应用层 EXECUTABLE 或请求自报字段当作 SQL 授权。正文只存在专表和本人明确请求的返回中，日志、审计、幂等回执、Scene、Artifact、分析事件均不得含正文。原事务写入专表并结算原幂等回执，失败整笔回滚。

### API / Contract Impact（冻结增量）

- 保留 `POST /api/v1/cases/{id}/scene/nodes/A4011/responses`、原外层字段、Bearer 和 8–128 字符 Idempotency-Key。新 response 严格四字段 `{action:"EXECUTION_FEEDBACK",contractVersionId:UUID,contractVersion:1..2147483647,note:string}`。note 按 FR-2。不接收作者、时刻、评分或额外属性。成功 200 返回原 DigitalUseSceneResponse，无私有正文或指针，不改变共享节点版本、路由、条款或支持日志。原请求原键合法重试保持原成功，异参 409。
- 仅在原 `GET /api/v1/cases/{id}/scene/nodes/A4011` 显式查询 `view=OWN_EXECUTION_FEEDBACK&contractVersionId=<UUID>&contractVersion=<正十进制版本>`。精确匹配原 ACTIVE，不能回退、新旧混读或从 openRevision 取数。200 严格 `{contractVersionId,contractVersion,items:[{id:UUID,note,recordedAt:UTC RFC3339}]}`，按 DB 记录时间、ID 升序，仅本人本版。无记录为 []。私有视图使用 `Cache-Control: private, no-store`。默认节点与其它节点不返回个人记录。未知或缺失私有参数拒绝，不回退通用 GET。
- 两操作沿原错误。401 会话无效，404 非本人或案不可见，409 版本、重放、执行资格及 Safety 冲突，422 非法输入，500/503 实际故障。拒绝不含正文。换版、失权或参与撤回后既拒绝新操作也拒绝旧键重放。生成时明确新分支并机械检查原 operation 反向投影，禁止删除原比较或放宽其它节点。

### Async / AI Impact

无新作业、AI、RAG、评分、FAQ 发布或提醒。原 A4011 其它 action、A4012、A5002、#410 孩子确认读取合同不变。

## Project Structure

归属均沿 `012-digital-use-assessment-runtime`。准入 PR 仅本目录五件及注册表新增 098 EXACT。实施 PR 只允许以下必要文件的实际差量。

- 上述 098、`apps/server/api/src/routes/digital-use-assessment.ts`、`apps/server/api/src/services/digital-use-node-response.ts`、`apps/server/api/src/services/digital-use-phone-contract.ts`、`packages/domain/src/phone-use-contract-repository.ts`。
- `packages/contracts/src/digital-use-assessment-schemas.ts`、`apps/server/api/src/openapi-spec.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts`。
- 测试、机械比较与登记限 `tests/integration/digital-use-runtime-hardening.test.ts`、`tests/integration/openapi-semantic-equivalence.test.ts`、`tests/db/a4011-own-execution-feedback.test.ts`、`tests/db/migration-atomicity.test.ts`、`scripts/openapi-check.mjs`、`scripts/g1-case-inventory.json`、`.specify/change-bindings/012-own-execution-feedback.json`。既有共享文件只改本增量，保留先合项。

## Verification Plan and Recovery

依 [任务](tasks.md) 先红后绿。合流逐项核对共享路径、前驱、权限库存与生成件。部署先迁移再应用。回退应用时停用新动作和本人读面，保留专表和历史，不向旧公开载体复制。真实数据开放和生产演练独立验收。
