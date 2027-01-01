# 012 Analyze — 候选、待精确冻结
与 008 的唯一 Core 写者无竞争：新场景意图不等于用户作评审决定；普通更正事务先真实保存，随后同案可重试的重核意图，解决历史卡案。GET 只读、POST 严格范围、旧 schema 兼容，避免因新增顶层必需字段破坏旧端。内部 slot 严格绑定本次请求与旧版本，候选来源在同事务内重算。真实合法的旧页面拒绝不是功能通过；需同时可达恢复，真实 UI 与 PG 贯通。
逐路径 Mode A 预核以 f3a01fd45771c0a72da63b43fdcf9cae303670be Main、1cbd92bc integration、d83a6dce #526 的 registry 最长规则为据：008 共享一条 Core 路径，012 的上述九条均在保护基线授权；index.ts 已导出原 schema。无新增 production path、新表/迁移/Authority 变化。CI 仍实际核，不能让本报告替代。
依赖分组：C01 的 service/domain/test blob 与 #526 相同，可在正式规划与授权后不等 #526 开始；012 route、assessment service、contract schema、lifecycle 也同，但本组实际新候选 producer、node response、OpenAPI 改动必须等 #526 真合后重新核对，FE 消费等正式同步；原 #526/#490 都不被直接改。不存在必须用户决定的锁/函数/URL 技术细节。
验收覆盖：M1-PF-01–05 与 M1-DU-01–05 的责任任务/真实证据对应见两个 tasks/checklist；M1-R01–04 四组端到端，R05 历史卡案、R06 保留分流/权限、R07 实际并发重登；Goal 判定 1.4 单独，既有合格对照可走真链但不可冒充 1.4 所有语义缺口解决。
当前尚未签 Audit1 PASS：正式 PR 应记录 exact Spec/Plan/checklist/tasks/analysis blobs，真正实施权限、全新 Audit2、CI及合后证据各自独立。

同仓组合新版对应精确新Spec 9e37448e；此前#527原D01等实际#526合入约束在原路线不变，新路线只等真实#528 Mode B与同仓精确再冻结/A1/适用授权后按可审组合树接线。不是开放跨仓消费或自授归属。原producer build调用的prepareProblemFormulationInTransaction是首次PRESENT专属授权的预验，另一preparePresent...负责首次owner lock；新动作都不调用，提取纯确定性内容构建，已有锁中的008用正确当前权威/mandatoryDependencies校验。新view拓展现权人物差别，不公开audit/评审裁决；合法人工重叠能主动分别核新draft，不能把409假恢复。明确旧字段、旧node/professional publication路径与授权时效；只对已有known lifecycle错误用toHttpError，真实DB故障仍500。新增C02和组合任务补M1-PF/DUs与M1-R矩阵。真实#528合入的protected base不应带registry净差；实际组合全量产品路径只一变更绑定、共享品生成单写。正式FE仍须 BE实际合入后独立同步。
