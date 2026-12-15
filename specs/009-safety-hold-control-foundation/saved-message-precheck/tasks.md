# 009 · Phase 5 保存消息检查任务

依次执行。每组先在 tests/integration/safety-saved-message.test.ts 写失败用例，再实现对应最小路径。不得只测纯函数或以跳过替代通过。

- [ ] SM-T1 用真实 030 保存和应用 RLS 建立来源、会话及权限校验，固定授权前零正文读取的查询观测。 [REQ:SM-01,SM-02,V1-C20,V1-C21] [VERIFY:同案双消息逆序准确匹配，错 run、主体、家庭、初始陈述、任务 run、停用、禁用重启旧 epoch、过期、缺授权及 profile 均零读取零副作用，保存 201、GET 和原幂等重放保持原语义]
- [ ] SM-T2 在真实事务执行正文锁、用途和规则保护及内部确定性评估，仅测试端提供缺失资产与专用依据。 [REQ:SM-02,SM-03,V1-C25] [VERIFY:逐项断言缺规则及过期撤销替代不适用时零读，已有 HOLD 优先，合法正负各读一次且绑定准确内容，未知拒答冲突分列，四项身份逐一漂移、错证据及非法输出无决定，默认启动无普通入口]
- [ ] SM-T3 实现使用事务和原 Enter 命令内守卫，覆盖同键重试、异源隔离与敏感信息检查。 [REQ:SM-03,SM-04,V1-C25,V1-C35] [VERIFY:正例 Case 版本加一且唯一 Risk Event、Case Event、审计与完成槽，否定全零写，同次并发和解除后合法重放不再评估，撤权不回放，注入末端失败全部回滚，正文标记不见于日志错误及持久结果]
- [ ] SM-T4 双连接按 R 结束与 U 加锁后两个屏障分别控制竞争，执行回归和治理检查。 [REQ:SM-01,SM-02,SM-03,SM-04,V1-C20,V1-C25] [VERIFY:正负分别竞争真实 099 停用、账号失权、成员或合规变化、同意撤回、规则替代和 Case 改版，先写拒旧、后写受锁，跨截止或不可保护拒绝，逐项记录读数和数据库前后差分，全部目标实际执行]

在已迁移隔离 PostgreSQL 上运行 pnpm exec vitest run tests/integration/{safety-saved-message,safety-production-entry,safety-enter-hold,dialogue-run-ingress,data-request-own-message-scope}.test.ts tests/db/{data-request-own-message-scope,safety-concurrency}.test.ts tests/domain/{safety-precheck,phase5-d6-real-external-authority-matrix}.test.ts，另运行 tests/integration/messages-*.test.ts 和 tests/integration/evidence-person-processing-gate.test.ts、类型检查和仓库治理，按 AGENTS 执行正式验证。记录实际 head、命令、环境、退出值、通过及跳过数，缺实库或跳过标为未验。
