# 012 Analyze — 候选、待精确冻结
与 008 的唯一 Core 写者无竞争：新场景意图不等于用户作评审决定；普通更正事务先真实保存，随后同案可重试的重核意图，解决历史卡案。GET 只读、POST 严格范围、旧 schema 兼容，避免因新增顶层必需字段破坏旧端。内部 slot 严格绑定本次请求与旧版本，候选来源在同事务内重算。真实合法的旧页面拒绝不是功能通过；需同时可达恢复，真实 UI 与 PG 贯通。
逐路径 Mode A 预核以 f3a01fd45771c0a72da63b43fdcf9cae303670be Main、1cbd92bc integration、d83a6dce #526 的 registry 最长规则为据：008 共享一条 Core 路径，012 的上述九条均在保护基线授权；index.ts 已导出原 schema。无新增 production path、新表/迁移/Authority 变化。CI 仍实际核，不能让本报告替代。
依赖分组：C01 的 service/domain/test blob 与 #526 相同，可在正式规划与授权后不等 #526 开始；012 route、assessment service、contract schema、lifecycle 也同，但本组实际新候选 producer、node response、OpenAPI 改动必须等 #526 真合后重新核对，FE 消费等正式同步；原 #526/#490 都不被直接改。不存在必须用户决定的锁/函数/URL 技术细节。
验收覆盖：M1-PF-01–05 与 M1-DU-01–05 的责任任务/真实证据对应见两个 tasks/checklist；M1-R01–04 四组端到端，R05 历史卡案、R06 保留分流/权限、R07 实际并发重登；Goal 判定 1.4 单独，既有合格对照可走真链但不可冒充 1.4 所有语义缺口解决。
当前尚未签 Audit1 PASS：正式 PR 应记录 exact Spec/Plan/checklist/tasks/analysis blobs，真正实施权限、全新 Audit2、CI及合后证据各自独立。
