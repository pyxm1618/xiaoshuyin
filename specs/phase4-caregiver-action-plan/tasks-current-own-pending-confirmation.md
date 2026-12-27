# U09 pending-only R1 · 任务（未执行实现）
| 任务 | 必要验收 |
|---|---|
| A1 | 验最高 product / tech 文档与现行源，旧预核真实 RED、四份原 DRAFT 冻结、原 accepted 历史，核新四稿真实 blob。新独立审核后才发展。 |
| P1 / U9P1 | 已真实 RED：现行测试-only fixture 原真实 proposal→CAN_EXECUTE 200→持久 PENDING_CONFIRMATION / CURRENT，无本人确认与激活。新候选实际普通 PG18.6/vector/TCP，真实注销及同人新 session 仅 Case，新 pending locator + strict exact 取原 ID/version/hash/CaseVersion/原全 feasibility；无 Task/schedule/job，无读取中业务表/审计/幂等写；若原路径仅知 ID，不能当冷登。 |
| P2 / U9P2 | 分别测试新 pending 与旧 DRAFT，真实 DRAFT 包括未答/UNSURE/NEEDS_ADJUSTMENT 保原；pending 不进 old locator/strict DRAFT，active/superseded/paused/非窄格式不能进新。非法/重复 query、额外/body/HEAD、UUID、schema、两成功 header、严格 error 无引用/ETag；原默认 GET 及原合法 POST 结果不变。 |
| P3 / U9P3 | 同家异人/外家/旧token/禁用、年龄不可信或未来生效/未知/未成年人、错 Case/非 primary/phase 或 safety、歧义、先前版本、多链/不同格式（真正约束下构造可行反例），所有既有 owner/RLS/同案锁真实; 原 Consent 撤回、源过期/撤回/不匹配、失效 approval/eligibility/proof、Case version/feedback 同版变换、两读之间 confirm 或新 head、真实 DB 时间与会话过期、read/write 双连接竞争（有锁等待实证）。不以历史默认 GET fallback 当现在。合法但源失配 locator neutral / detail拒；损坏存储schema（如缺 reasonCodes）两个新读500/no ETag/ref，合法结构错版/stale拒；pending缺 persisted validation 拒，绝无成功无 feedback。所有负例必须非伪环境/非管理员绕过授权，只有隔离存储负例可在保约束管理夹具造，清晰区别。 |
| P4 / U9P4 | 新接口 no-store 和真实 Case ETag 对比 exact body CaseVersion；FE 独立线核 new cold happy/deny，不以 UNAVAILABLE 诱发新建，无自动confirm；若另测原显式 confirm 正例在独立隔离案另作（不污染恢复案），原 POST 收完整旧独立门禁。 |
| V / A2 | 只许可六生产路径+审定合同+新4 artifacts+新定向测试与精确已有 API surface 断言+实际G1 inventory。真实 node/bun 固定依赖、OpenAPI compile/check/sem diff、type/static、真实 change binding / ownership、针对 U09 原 DRAFT/ACTIVE/POST必要回归、无漏测试；全新独审 exact head。正式写另经批准且复绑 exact object、正式6 CI/双G1/CANONICAL、唯一merge窗口、真post验收，在当前已 accepted integration 才进官方队列。 |
