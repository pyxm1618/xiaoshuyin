# 001 A2001 本人成年来源 · 待开发授权

- [ ] D4-T1 · D4-1/2/4。隔离 PG18 合成资料、真实受限登录与 TCP HTTP，先复现计划第 3 项九条路径及同事务 MP5。 [VERIFY: 逐条记录原有效对照、仅来源失效的预期与实测差异、业务表前后差分及 MP5 返回，不以跳过或别的门禁先失败代替]
- [ ] D4-T2 · D4-1/3，依赖 T1。仅实施 115 并补原绑定。 [VERIFY: 计划第 4 项三组迁移与三组双连接时序，核对签名、owner、ACL、执行身份、配置、RLS、锁序与历史行，冲突无部分提交，重验 T1 全部阻断]
- [ ] D4-T3 · D4-1/2/4，依赖 T2。按年龄门禁分别覆盖 SELF_STATEMENT、OTHER_MEMBER_RELAY、GUARDIAN_RELAY、GUARDIAN_OBSERVATION；逐项阻断 MANUAL_DEVICE_DATA、STAFF_RECORD、SOURCE_CONFIRMED、AI_HYPOTHESIS、缺 Profile、两个未成年段、UNKNOWN、未来生效、未成年模式、缺来源与无法裁决冲突。 [VERIFY: 记录每项真实角色结果与控制变量，无法构造者提交具体约束和定义，不放松约束，缺证据列待验]
- [ ] D4-T4 · D4-2/4，依赖 T3。复跑跨人案、失权、监护及补评隔离，合资格本人题位关闭或不可新授予后仍可管理原决定，拒绝及未选各自普通答案仅保存一次且无任务。 [VERIFY: 逐场景 HTTP 与库内结果、两端类型检查、G1 清单与实际用例逐项对账、bun run openapi:check、bun run verify-all、精确候选 CI 及独立 Audit 2，模拟或未执行不得计通过]
