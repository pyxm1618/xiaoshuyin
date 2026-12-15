# 已评审定义的发布事务与验收

2026-12-15 · Planning AI 2 · Phase 3 · 基线 27d0dbf1，输入 74ffa74e。承接同目录 reviewed-definition-spec.md 全部条件。遵循总产品需求专业知识版本化、总体技术架构 §19A.2、V1 产品 §2.7A/C34/C35/C37/D42/X01、技术 §§12.6、13.1、28.10、32.9A、40。仅冻结工程机制。

## 归属和顺序

Mode B，PR 1 只规划与准入，可与已独立通过 Audit 1 的 #472 同批，合入受保护 Main 并取得 Owner 有效授权后才可进入 PR 2。开发前检查 Main、#473 S1 dec5e8ea 的实际落点、现有并行写者及 108 是否空闲。冲突先调整准入并复审。PR 2 在同一变更清单分别绑定两个 feature，原有路径不扩大授权。

|归属|唯一允许的生产路径|责任|
|---|---|---|
|016 T1615|apps/server/api/src/services/intervention-definitions.ts|创建与后继的受保护分支，保持原资格与审计|
|017 T1710|apps/server/api/src/services/professional-knowledge.ts|051 私有签名、受保护创建依赖、授权保护、默认复读及发布编排|
|017 T1710|packages/domain/src/professional-knowledge-repository.ts|受信命令序列化、同连接精确查询与提交|
|017 T1710|db/migrations/108_reviewed_intervention_definition.sql|唯一新增 EXACT，扩展 051 事务入口及配套定义保护，不授权其他 SQL|

先运行 A 的基线红例，再按 T1710 数据库与创建接口 → T1615 两个调用点 → T1710 发布与联验推进。016 继续使用现有 intervention-definition-repository 返回的新行，无需修改。#473 的 submitCompiledIntervention 原样传递第三方资格依赖给两个创建服务，无需改编制器。无外部 API、通用签名服务、生产凭据或新环境变量。

详见同目录 reviewed-definition-acceptance.md 的 A–D，清单与任务见 reviewed-definition-checklist.md 和 reviewed-definition-tasks.md。
