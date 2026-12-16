# 001 成年来源核验 · Phase 2 D4 · Mode B

依据同目录 spec-a2001-adult-age-authority.md D4-1–4。Constitution Check 通过。沿用服务端 Profile、PG18、原事务与受限角色，接口、依赖、运行配置、年龄采集与更正流程均不变。

1. PR 1 仅为 001-family-identity-core 登记 EXACT db/migrations/115_a2001_adult_age_authority.sql。基线 656f05d7 的迁移及登记、规划与开放 PR 变更路径未见其他 115。合并前复核并行准入。Owner 合并生效并明确授权后，PR 2 才可使用该路径，届时在 .specify/change-bindings/001-a2001-model-purpose.json 原绑定追加该项，遵守 v3 对主 spec.md、tasks.md 实际差异的要求，保留已有冻结正文。
2. 先在 tests/integration/a2001-model-purpose.test.ts 以原合成场景建立失败对照。唯一生产变化为在 115 中以 CREATE OR REPLACE FUNCTION 保留 110:155–168 的 app.mp_actor(c uuid)，在同一 Profile 谓词加入迁移 099:454–455 的四来源限定。保持调用者身份、search_path、app.mp_case 本地设置、FOR SHARE OF a,p,m,profile NOWAIT 与外层 READ COMMITTED 顺序。无 DROP、增权、回填或改写历史。
3. 用各自满足前置条件的独立样本做九项 TCP HTTP 对照。三读为当前题、已答本人发现、按决定精读，三写为授予、拒绝、撤回，三重放为分别成功后的原键原参。先证明同人同案原路径可达，再只改来源为 AI_HYPOTHESIS，仍为 ADULT。逐项要求 404 CONSENT_NOT_FOUND，无内容或回执，决定、审计、幂等与任务无新增业务写入。另在原 MP5 同事务用有效合成链作对照，失权时无可用引用，不接消费。
4. 比较空库安装、保有决定和回执的基线升级、迁移器重放。记录目录属性、函数定义、权限、RLS、历史行与迁移账。双连接以屏障区分来源先提交、判定先持锁、来源写锁未提交三种顺序。分别核验重读阻断、更改待判定事务结束后才生效、NOWAIT 冲突整笔回滚后按新事实重验。不得缓存判断。
