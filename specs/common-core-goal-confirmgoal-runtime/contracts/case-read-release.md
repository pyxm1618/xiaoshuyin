# FE-003 / FE-006 读取结果释放合同

适用 Main `b091479141ac2943fddaf813189c0972190b7b55` 上 #367 已批准的 FR-R2-06 / GRR-006、V1 技术设计 §9、§28.11、§29.5–29.6。002 / Goal 共享一个事务入口，每个来源仍由其原有规则决定。此文定义开发与验收合同。

## 事务与结果释放

1. 两个新 GET 保持 `app.authenticate`、禁用 HEAD 自动派生，设置 `Cache-Control: no-store`。只为新 GET 在 `app.ts` 显式传递已有的 runtime sessionSecret，调用 `auth/session-token.ts::verifyToken` 验证同一个 Bearer，绑定 `request.actor` 与已验证 Account。每次请求无条件重验，缓存的 actor 不构成时效凭据。继续沿用当前 Family 和错误语义。
2. 新 `apps/server/api/src/auth/case-read-release.ts::withAuthorizedCaseRead<T>` 接受 pool、已认证请求身份/Bearer、现有 sessionSecret、目标 Case ID、来源回调。用 `db/tx.ts::withIdentityTransaction` 启动 READ COMMITTED。复用 `getAccountById(...,'FOR SHARE')`、`hasAuthenticatedSessionAuthority`、`assertIdentityContextMatches`，以 SELF_IDENTITY 重核 Account 状态、epoch、Person 绑定，再切回 FAMILY_MANAGEMENT。当前 Family 由 `requireCurrentFamily` 得出。
3. 在同一个 client 内验证 Family scope，取得现有 Family `FOR UPDATE`、精确 Person / membership 行保护和 Case 行锁；先取得 actor Account，主体 Person 早于 Family（沿现有绑定方向），Family 后取 membership/Case。取锁后重新解析当前 Family，再做 `requireFamilyAction(CASE_READ)` 及精确 Case 身份、版本和 RLS 验证。只有这一步后的事实可进入投影。丢失 Case 权限、未知案和不匹配统一无存在性信号，已知认证失效 401。保留既有 malformed 与 current-Family 歧义合同；已知授权失败与真正 DB、连接、提交错误分别处理。
4. 回调在原 client 上收集并锁定所需原 owner 来源，Family→Case→下游特定行。用真正参与行、当前 Consent 链头、依赖 Evidence 当前版本及 source owner 的 RLS/用途规则。必要源无可用可协调写锁时只允许该组按冻结规则掩蔽/UNKNOWN，Case 根授权无法证明则禁止返回 200。禁止为确认是否“其实存在”而越过 RLS。响应预先构造为严格允许字段，禁止日志/缓存/输出原始证据、认证材料、准备中的正文。
5. 锁全部取得并且所需事实锁内重读后，用同一个数据库 `clock_timestamp()` 采样事务内最终授权时间 `releaseAt`，在持锁期间完成严格 DTO 校验和期限校验。各来源用该时间检查 validFrom/validUntil；`transaction_timestamp()/now()`、预查询时间、JS worker 早期时钟与单纯快照均无效。有 protected 候选时先在同一事务绑定的有限 bridge 预检/持有确切相关锁，再以同一 `releaseAt` 重验；预检不返回 proof 正向或受保护数据。两次内部调用只接受相同的 exact 当前 Case/Goal，预检许可不跨事务。桥内旧 private 059 的时钟判断也要与 `releaseAt` 一致，见 Goal plan。将已知非 protected 期限用于提交成功后发送前的保守短路，至少再次检查签名会话绝对 expiry；源无法安全重组则放弃此次输出，走已冻结的错误/掩蔽合同。只在 COMMIT 成功后一次性发送，任何错误/回滚不得先发 200 字节。线性化点是成功提交事务内、最后共同授权时间的裁决。读取先成立允许发送当时获准的结果，后来发生的撤回不能成为该 GET 或后续 POST 的可复用许可。任何发送回调或序列化路径不得在这里再加载未经验证的新事实。
6. 争用涉及反向锁序时，用 NOWAIT/整笔回滚的方式结束试次，再按正常事务重入。到期或确定拒绝者按各自合同返回，争用耗尽、未识别 SQL 错误、COMMIT/连接故障仍按真实错误传播。两个读入口不调用任何命令处理器及其幂等锁/回执。实现可用有限的一次内部重新取证来处理已识别的 NOWAIT，严禁提交半份响应或让迟到重试抹去根因。GET 零业务写，059 如启用只能有事务临时 access guard 且最终归零。

## 现有作者、失效路径与所需验收

| 失效或换版 | 已有服务端事实与锁序 | 新读取的验收 |
| --- | --- | --- |
| Auth logout / Hard Disable / 已签发 Token 到期 | `routes/auth.ts` 更新 Account epoch；`getAccountById` 已有 SHARE。Hard Disable 和 re-enable 转换推进 epoch；`goal-responsibility.ts` 是 001/Goal 已使用的签名验证+Account SHARE先例。到期无 writer。 | 两时序均实测等待与状态；旧 token、重新启用、另一客户端、提交或序列化间到期，过期无 200；方差测试覆盖 `>=` 边界及 DB 时钟与进程时钟偏差。 |
| Person / current Family / membership / participation | `repository.ts::resolveCurrentFamily` 保持原规则；绑定 gate 先目标 Person、后 Family/membership；`participations.ts` WITHDRAW 对 059 源先取 Family 再取 participation；059 触发器的 Family NOWAIT 是反序后备。 | 精确当前身份和出处参与关系，re-read 后 Case 失权同样 404，单源失效只屏蔽受影响组。还原源参与/转移的真实 writer；无已证 reader/writer 配对的来源保持关闭。 |
| Consent | 001 `routes/consents.ts` 撤回以 Family 在前，等待后重读 current chain/profile；原 T074 真运行覆盖下游 Goal 与 evidence 冲突。 | 仍需两条新 GET 的双会话实际链头/版本、用途、必要受众及 phase，不借用原测试作为 GET 验收。失效前决策不得写作真实授权；读取前者才允许读取有效结果。 |
| 普通 Evidence/008 | 003 `evidence.ts::assignConflictGroup` 与 routes/messages 的更正负责人使用 Family fence；要重读源的 supersession、冲突、版本、可见性和时间窗口。008 的元数据披露与 execution basis 是不同原有规则。 | 对各真正用于正向结果的路径逐一确认版本、源 fresh read、实际 writer 共锁；覆盖撤回、更正、冲突、未来生效及过期。只证实某一个 writer 不扩展到其余 writer。 |
| Case / Scene / Goal | 002/008/012 和 Goal 命令主要 Family→Case→F或下游。Staff ResolveRisk 取得精确 Case 锁，不能只靠 Family。Scene 实际状态 writer 位于 `digital-use-node-response.ts` 等，各动作的持久门禁由命令 owner 提供。 | Case 锁之后读取独立 F/Scene/Goal 版本；证明每个用于正向动作的 writer 都有匹配 fence，尤其打断当前 package/A2010 的变更。套用实际双方顺序并覆盖已失效写门禁。 |
| Protected 059 | 原私有谓词、source guard、lineage、protective review；应用角色无私有 EXECUTE。child 账号失效与 membership 必须在 Goal 的有限桥内同锁复核。 | 专用迁移测试、双真实会话、私有 ACL、源账户/参与/时效，以及 guard 归零。授权范围、动作写时重验均保持。 |

## 规划阶段实证及责任边界

本地隔离 PostgreSQL 18.6，按仓库迁移 runner 应用 Main 73 个迁移。真实 `xiaoshuyin_app` 无 BYPASSRLS/DDL；账户 SHARE 与 runtime logout 真实阻塞双顺序通过，Hard Disable 以独立 privileged fixture 更新重现双顺序；Family 双顺序、会员行锁与 scope 可见性、事务时钟与真实到期反例、私有谓词及 guard ACL 均得到实测。两个现有事务一旦锁序不同，即使旧测试通过，也需验证新增读法。Membership DELETE 只用于独立数据库行锁实验。现有测试五文件 26/26 通过（T074、059 两 DB suites、Goal 责任 HTTP、旧 Case 零业务写）。以上证明现有写路径和锁原语，为组合实现的依据。验收表中的新 GET、真实分支并发、桥内时效与故障回滚继续由 Development AI 执行，来源 owner 必须确认其新增接缝和任何未能证明的 writer 配对。

标准 RED/GREEN 命令为 `bun run vitest run` 指定两线 Plan 所列目标文件，在真实 migrator/runtime/admin 测试角色及隔离 PostgreSQL 下运行。以不同连接的 `pg_blocking_pids` 或确定性 barrier 确认等待，记录事务胜者、实际 HTTP 分支、特定字段、业务表计数/版本、guard 清理及最终写操作结果，不能用 sleep 猜先后或以获准 fixture 宣称真实来源发布。
