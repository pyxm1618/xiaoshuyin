# Slice 16 G2 / Phase 4 联合实施任务

实施顺序为 **准入与 Owner 开发授权 → JT01 → JT02 → JT03**。同一 Development AI 沿原 #320 分支执行。三个任务仅覆盖 [联合 Spec](g2-phase4-joint-delivery-spec.md) 的改动，采用 [Plan](g2-phase4-joint-delivery-plan.md) 和 [Checklist](g2-phase4-joint-delivery-checklist.md) 的边界及可观察验收。原冻结任务及其有效证据仍按精确范围继承。

### 实施准入

在实际保护 Main 核对唯一新增生产路径 `db/migrations/075_phase4_caregiver_protected_write_locks.sql` 的 exact Phase 4 grant 和 #330 门禁后，核对本次 Gate 记录并取得 Owner 给原唯一 Development AI 的明确授权。当前获准路径与候选迁移边界见 Plan §5。取得实际 #320 Main、Head、Objects 和 #358 相邻 baseline，有限核对同名文件及 073 相关 writer。确认原专用工作树 clean/ancestor 后仅 fast-forward，原 #320 的 manifest 随实际开发差异收敛。

### JT01 事务根、精确 Owner 保护与受信 SQL 边界

- [ ] JT01 交付同 client 的受保护事务能力与 Phase 4 DB 必需的作用域内锁和时钟。 [REQ:J01,J02,J03,J06,J07,JA01,JA02,JA03,JA06,G2-S01,G2-S02,G2-S03,G2-S04,G2-S05,G2-AS01,G2-AS02,G2-AS03,G2-AS04,G2-AS05,G2-AS06,G2-AS08,IPU-T05,IPU-T08,016-T1603–T1607,016-T1609,V1-C20,V1-C35,V1-C37] [VERIFY:intervention-protected-use.test.ts; intervention-protected-use-concurrency.test.ts; intervention-eligibility-snapshot.test.ts; professional-publication-use-guard.integration.test.ts; phase4-caregiver-trusted-commit.test.ts; phase4-caregiver-plan-execution.test.ts; db:evidence; change governance exact path]

  - 016 入口落在现有 `apps/server/api/src/services/intervention-professional-authority.ts`、`apps/server/api/src/services/intervention-eligibility.ts` 及两条既有 016 domain 变更。实现 Plan §1–§3 的根和续体，绑定每次物理 RC 单次作用域。输出给 JT02 的是事务内实际保护续体、精确单项／完整目录事实运算和 deadline/失败信号，成功结果只由外围事务根在确知 COMMIT 后返回。退役公开 attempt 裸 client 工厂及有限回滚旁路，原 point 查找无权触发受保护操作。
  - 继承 G1、canonical exact mapping、独立保护与完整集合，不变更 017/072 或公共事务文件。保留 `intervention-protected-binding.ts` 的真实 RLS pins，按 Plan §4 证明已有写方锁序。测试每一类未知、错误和失效的实际零读，与全部合法源交叠的一次正向。用实际测试 Owner clock 检查读取前、读/写处、等待后、原最终复核与纯收尾。在旧测试以无期限为唯一正向的同名位置保留收尾效果、增加合规有限正向，替换已被 J01 裁决掉的旧限制断言。
  - 前置已生效后，以 Plan §4 的 exact key pin、三条现有受信函数的细小 clock/等待边修正和 062→054 的 exact activation enqueue 截止作为新 SQL 的生产边界。预锁一个实际配置 key，保留签名协议和 private key ACL。补充实际未被 Case 等原协议覆盖的 exact lock，不引入通用事务设施。现有 queue producer 接口不变。覆盖 fresh/升级及第二次运行零迁移，核对旧 052/054/056/057/062/072 checksum，ACL、固定 SQL scope、无 DDL 权限。实际等锁证据必须覆盖私有 key、精确 Plan/validation/links、以及权限仍适用的 queue INSERT。
  - 验收要有一条合法有限使用的已提交效果及过期应拒绝的零效果。以 pg_blocking_pids 或等价证据观察两种真实 writer 先后。未知结果用同库结算证据和新授权重试测试。异常被捕获、跨 client、同 client 新事务、退出后调用与 RR 各有独立证据。测试保存 GOAL/Consent/Compliance／Participation 的精确锁及有效期。出现未分类授权依赖等待或无法确定实际截止的生产入口保持关闭，并在验收记录指出具体 Owner/SQL。

### JT02 在原 Phase 4 入口完成联合使用

- [ ] JT02 收口 Catalog、Selection／Proposal、Feasibility／Activation、当前 Replay／Projection／Feedback。 [REQ:J01,J02,J03,J04,J05,J06,J07,JA01,JA02,JA03,JA04,JA05,JA06,G2-S04,G2-S05,G2-S06,G2-AS03,G2-AS04,G2-AS05,G2-AS06,G2-AS07,G2-AS08,T004–T007,V1-C05–C09,V1-C20,V1-C22,V1-C25,V1-C28,V1-C37,Case-E,Case-G,Case-I] [VERIFY:digital-use-canonical-no-model.test.ts; phase4-caregiver-command-authorization.test.ts; phase4-caregiver-trusted-commit.test.ts; phase4-caregiver-execution-feedback.test.ts; phase4-caregiver-followup-queue.test.ts; actual PostgreSQL writer waits, persistence and canonical public contract checks]

  - 依赖 JT01。仅改变 `apps/server/api/src/services/caregiver-action-plan.ts` 的事务根与受保护消费者以及 `apps/server/api/src/routes/caregiver-action-plan.ts` 的 Catalog 会话内部入参。目录先薄接 complete set，锁所有适用 Owner 后在同一保护获取完整精确集合。只得已验证的正确过滤，现有 DTO/no-store、RR、已知空包语义，目录预览零 command audit。
  - 复用现有 057 Draft、062 Plan 和 054 Feedback path、派生状态与资料校验。把命令的新执行与受保护重放放在同一根的相应分支，使用原幂等 key/requestHash/lock/peek 和真实写审计。只为本 feature 的新作业增加实际 receipt INSERT 的提交前时钟 guard。新写作业在原签发点取得单一短凭据并经已有 DB verifier，精确检查入队使用点和最后 session/approval/credential 检查。链接每个命令前后实效、持久记录和回执。与老版本协议或已有验收的变动，逐项记录与 J01/J02 的理由。
  - 证明 stale receipt 没有复活当前授权，最新 Plan、历史和披露维持原精确 scope。GET 在保护开始后的可降级过期按 Plan §3 先确知回滚，再通过新范围合成既有历史结果。保留 T007 普通反馈原有的 exact Test-only 环境和事务隔离准入，Safety Hold/ResolveRisk 均仍可独立工作。激活后的 Case revision 自增纳入精确复核，并在写失败、队列失败、回执失败及结算失败中核对没有业务部分成功。

### JT03 恢复原 55 项，并交新 Audit 2

- [ ] JT03 在真实迁移 DB 与普通 app role 验收联合候选及原回归。 [REQ:J01,J02,J03,J04,J05,J06,J07,JA01,JA02,JA03,JA04,JA05,JA06,JA07,G2-AS01,G2-AS02,G2-AS03,G2-AS04,G2-AS05,G2-AS06,G2-AS07,G2-AS08,016-T1605,016-T1607,016-T1609,T004–T007] [VERIFY:digital-use-canonical-no-model.test.ts 29 original failures; phase4-caregiver-execution-feedback.test.ts 26 original failures; exact same-name inventory and all original assertion boundaries in Checklist; canonical verify-all; six required CI jobs; fresh independent Audit 2]

  - 依赖 JT01、JT02。复用 `tests/support/protected-publication.ts` 的真实 051 publish/review 历史 fixture，测试分别提供正当 scoped publication、普通 app、G1、独立受控资格/批准/集合、适用 Consent/Compliance/Participation 和精确 Goal protective facts。每条验证以与运行产品相同的命令/查询入口走过。只对仍无正式输入的 Owner 用隔离测试数据。T007 必须先真实准备 ACTIVE Plan 和关联 Task/Schedule，再执行原 26 个正或拒绝用例。Phase4/016 都使用原真库套件，保持原可见错误、200 空目录、触发器/TCP/等待证据。
  - 逐项对照 Checklist D01–D29、E01–E26 的位置及历史已绿灯。每条异常验收都展示真正达到目标 DB/业务动作、实际错误与原状态码、前后整笔状态。相同码的更早异常不能过关。核对测试数、名称、原有安全负例、未删/未跳过，并分别保留“严格过期”、“已授权纯收尾跨期”、“真实撤回串行化”和“结果未知”证据。原 G2 AS01–AS08 及 #354 实际兼容性必须在同模型再次执行。
  - 更新原唯一 manifest `.specify/change-bindings/intervention-fact-read-scope.json`，精确比较两个 feature 的生产差异、最长匹配，按当前 branch PR diff/受控 baselines 验证治理。运行 `node .specify/scripts/validate-governance.mjs`、`node .specify/scripts/validate-change-governance.mjs --base <Main> --head <Head>`、`bun run db:evidence`、`bun run verify-all` 和正式 CI。记录该候选的 Head/Base/merge base、实际测试 commit/Tree、run/attempt、测试日志与制品、真实成功/失败以及升级和重放。接口/静态检查、正式六项和后续独立 Audit 2 均有效后，由 Owner 决定何时合并和登记实际技术交付。Real Source Integration、Professional Approval、Production Release 依据各自实际 Gate。
