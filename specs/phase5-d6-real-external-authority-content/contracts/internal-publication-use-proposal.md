# D04 内部专业发布受保护使用：最小准入提案

状态：PROPOSED / NOT IMPLEMENTATION-ADMITTED。基线 Main `d7ae2d18dfe057afba55e3f16a14035540fe7480`；保留 #320 原分支与合并门禁。沿 Phase 5 D6、Slice 16/17 既有工作，不新建专业平台或第二批准账本。

## 已确认的责任归属

小树荫自身已有专业内容候选、审核证据、版本发布与退役模块，不需要等待一个未被识别的外部发布 SaaS：

- `professional-knowledge.ts` 的 `createKnowledgeCandidate`、`recordKnowledgeReview`、`releaseKnowledgeVersion`、`retireKnowledgeVersion`。
- `professional_knowledge_versions` 保存 lifecycle、review/validity、revision；`professional_knowledge_approval_evidence` 保存精确内容/来源/语义绑定、审核身份与资格引用。051 可信提交将签名绑定到当前事务，原子写入发布/证据/审计；它不创造专业批准。
- `staff_assignments` 与原 C3 grant/revoke 是内部授权唯一来源；撤权复用 `AUTH_ACCOUNT` 锁。账户 Disable 仍按原账户 Authority。
- 058/060 消费函数验证当前发布证据、Staff 与有效期，但没有贯穿家庭事实读取和最终判定的 publication row lock。

**尚未实现的部分必须作为内部技术任务处理：** 将这些已有内部发布事实接到 D42/Slice 16 的不同消费端口，以及把发布/Staff 读取锁保持到受保护使用结束。源码中的“external”指相对于 Knowledge/Intervention 领域的独立 Authority，不能直接解释为已有或必需的外部网络系统。

**仍不可自动生成的事实：** 真实专业资格与具体版本批准。当前保存的是其证据引用/快照，不是完整资格登记或独立签发系统。不得从 Staff、已发布状态、review evidence 或签名反推资格成立；也不能宣称内部版本锁会阻止未接线的外部资格撤销。

## 真实取证改变了方案

`internal-release-lock-probe.mjs` 在独立 `xsy_d6_probe` 上运行，使用仓库 67 条实际迁移、Node 26.13.0、PostgreSQL 18.7 / pgvector 0.8.7；只插入明确合成的测试版本，不是生产批准。

1. 实际家庭运行角色为非 superuser、NOBYPASSRLS。其 REPEATABLE READ 事务在另一事务完成 RETIRED 后仍读取旧 PUBLISHED。
2. 同一运行角色普通 SELECT 看见 1 行，`FOR SHARE` 看见 0 行：现有 UPDATE RLS 不允许家庭消费角色锁发布行。
3. 仅作为机制原型，由隔离库管理员持有 SHARE 锁；`pg_blocking_pids` 证明退役 UPDATE 确实等待。释放后退役成功，新家庭事务看不到退役版本。这不是生产绕过授权的方案。

因此，不能以“已有 verify 函数”“事务级快照”“多查一次”声称撤回保证成立；也不能在家庭业务代码直接加锁或扩大其 UPDATE 权限。

## 最小技术方案与约束

### 1. 内部发布事实只复用现有版本与批准证据

- 以 exact published asset/definition 对应的已登记绑定解析现有版本与 approval evidence。复用现有 `professionalContentPackageRef` / `interventionDefinitionRef`，但必须逐一证明它们涵盖消费资产的具体内容/hash/scope。
- 不自动将任意 Knowledge 审批变成 Intervention 审批，也不把 Knowledge 的包纳入当成 Slice 16 的包纳入；未登记、错 hash、scope 不覆盖或出现多匹配时拒绝。
- 若真实批准记录不在现有 evidence 通道可表达的范围，先记录这个具体映射冲突；不临时添加第二账本或将快照当新 Authority。

### 2. 窄数据库守卫，保护一个使用区间

- 在原专业发布模块增加小型受保护 SQL 入口，只接受 Case/Family/actor、exact publication/version/revision/proof/hash 及对应 reviewer tuple。
- 入口验证现有调用目的、真实家庭授权和资产精确绑定；在受控数据库角色下锁 exact publication/version 行，并按原 Staff 撤权/Account Disable 协议锁 reviewer Authority。普通家庭仍无专业 UPDATE/任命/发布权限，不允许身份切换成 reviewer。
- 同一事务保持锁直到合法本地事实读取、最终判定及必要业务写入完成；不返回一个可带到另一事务使用的“有效 token”。失配、失效、死锁、连接失败或崩溃均回滚。
- 复用原退役/失效/替代写入，不新增生命周期。发布撤回由已有数据库状态变更与 guard 持锁串行化；撤回请求在等待时不能响应“已生效”。读者先完成与撤回先完成的排序各有实测证明。
- 时效失效不会等锁：读取前与最终决定边界均检查服务器 wall clock 和最早截止时间。已经读取的事实在随后到期时不得继续形成判定；原日志/结果释放边界保持现有规则。
- 新 SQL 必须经独立有限路径准入与 migration/RLS 审查；不得修改已有 051/058/060 历史 migration。禁止新增广泛 SELECT/UPDATE RLS 或万能 SECURITY DEFINER。只有实际新的窄函数按已有受保护函数模式执行；必须独立审查其 FORCE RLS、search_path 与上下文不能被伪造。

### 3. #320 只消费守卫，不接管原分支

- 为现有 authority port 增加“同一事务内受保护使用”的窄协议。独立 `resolve/revalidate` 可以保留用于预览，但不能授权 facts read。
- 原 #320 执行线在既有 PR 内将授权、Consent/Participation/Compliance 检查、`resolveFacts` 和最终 evaluator 纳入 guard；当前 getter 默认 unavailable。
- 本工作线先提供 shared upstream guard；未经 Owner 明确交接不改 #320 的四个候选路径。接线前由两工作线确定唯一 writer 和提交顺序。

### 4. 资格撤回不能偷换成内容退役

内部发布和 Staff 撤回是可独立实施的技术范围。资格仍须有真实权威来源及其 current/revoke 合同。

- 如果现实资格源由项目负责验证/保管，使用其真实记录的受保护验证接口；不新建资格平台，也不自动签发資格。
- 如果现实资格源实际上是外部即时撤权 Authority，必须提供与该受保护使用区间兼容的可执行保证，否则该正例继续 unavailable。内部 guard 不冒充外部串行化。
- Owner 只需确认实际资格/批准记录的现行保管和验证渠道及项目授权责任，不需重新提供原作者姓名/证照或重复审查原稿。技术实现不能自行选择“资格变化晚些生效”来降低现行 Authority 要求。

## 准入与分工请求

建议批准 **原 Slice 17/16 + D6 上游守卫的 Mode B 有界准入准备**，不是生产放行：

1. 延用既有专业版本/evidence/Staff Authority；不新增专业功能、不改四份 Docs。
2. 原 017 所有者负责 exact publication 映射与窄 SQL / repository helper；D6 负责已有 provider 组合；016 原执行线负责消费协议，#320 由原 writer 接入。
3. 已有精确路径有对应 owner；新的 SQL 函数 migration 与必要 helper 的实际有限路径须在独立准入中登记，编号仅在实际核对后分配。不要以 D6 身份跨写 016/017 未授予的路径。
4. 同一有界规划补充完成交叉分析、Audit 1 / Planning Freeze 和 Owner 实施授权后，先用合成 Authority 做技术 RED/GREEN。专业内容是否批准与该机制开发分开，不再因为缺真人记录无限期阻塞 guard 开发。

必需验收：真实 app role 的授权正例/跨家庭负例；撤回先完成零 owner read；读者先进入 protected use 时撤回实际等待；读取与最终判定之间撤回/Staff revoke/Account Disable 的双向顺序；时间截止、错 revision/hash/proof/scope、provider 不可用、异常/崩溃、旧回执重放与无 partial audit/write。资格撤回正例仅在其真实权威合同已接入时才声明。

## 本轮直接推进的发布准备

`phone-contract-publication-candidate.json` 已生成 EXAMPLES/FAQ 两种现有端口的精确绑定，状态为 PREPARED_NOT_REGISTERED，approvalRecords 为 null，未执行发布。

`validate-phone-contract-publication-candidate.mjs` 直接使用现有 content resolver/hashPayload，核对 DOCX SHA-256、原稿转录、Git blob 与两种绑定。它不创造 packageId/proof/reviewer，也不重复专业审查。选择具体发布内容处理、取得真实记录后，直接消费此候选，不再重新整理素材。

## 尚未完成的验证

独立 SQL probe 四项观察已执行；它只证明内部机制缺口和锁原型可行性，不是 #320 修复或端到端资格撤回验收。当前尝试运行三文件既有 D6/Safety/Intervention 回归：bunx 出现 IPC Channel closed，改用 Node 26.13.0 的 threads 执行后进程 exit 137；没有测试通过结论，不停止其他工作线容器或修改测试断言。
