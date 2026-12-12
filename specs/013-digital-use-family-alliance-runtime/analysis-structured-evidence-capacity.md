# 家庭联盟结构化证据容量｜Analyze

对账基线 `b15be4a5355b96bd7a6cdaafca91193ec51b2d20`，规格冻结 Head `e7d955c396fe7a830eb59b4998cc5599e1f36a19`、Spec Blob `d97905e47691b8c22f3e8924d6a39d9d5652115e`。四份 Authority 与快照逐文件核对。原业务冻结卷留在原文件。

| 规格与验收 | 原路径核对与分析 | 任务 |
| --- | --- | --- |
| S13-CAP-01、AC-CAP-01/02 | 原表保留时间及情绪、反馈、压力、自我成长。现行 `family-alliance-schemas.ts` 允许四个独立叙述字段与 64 条。结构存于目标版本，`family-alliance-semantics.ts` 又把整份规范 JSON 和前缀作为陈述，writer 的 JS 8,000 界得到数据库 `assertions_content_check` 的独立防线。正常业务容量须保持两层。 | T1326/T1328 |
| S13-CAP-02、AC-CAP-03/04 | 003 现有 writer 做本人授权、provenance、更正、审计和 Formulation 失效。094 将原行和整份正文成对保护；普通 writer 和 RLS 继续约束。source key 分开定位进度及独立备注，保持原 ID 拓扑。 | T1326/T1329 |
| S13-CAP-03、AC-CAP-03 | 现有 Scene 查询用 `LIKE` 取全文再筛 Person，新增定位改用 exact scope/source key，不把 `_` 当通配符。问题建构和家记的文本来源已有 `DUA:v1:` / A1001 窄前缀，引用查询与 Phase 4 现行源索引只投影元数据。共用文本读须拒将保留标记投影为原文。授权 Scene 仍用同一 Evidence ID 在窄读入口取全文。 | T1326/T1328 |
| S13-CAP-04、AC-CAP-01/02 | [Stage 1 基线与 Fastify 5.12.8 探针](https://github.com/pyxm1618/xiaoshuyin/pull/430#issuecomment-7639515287) 已区分真实应用存储失败与 1 MiB 入站失败。6,256,939 B 的满量紧凑 JSON 带转义、四个最大版本及备注，适配 8 MiB。家庭联盟 `rethrowFamilyBusinessError` 当前会重建错误并移除原提示，需在 013 已登记编排处落实固定纠正提示。作用域、真实流式计数和 422 恢复由候选测试证明。 | T1327/T1328 |
| S13-CAP-05、AC-CAP-04 | 当前家庭联盟编排先选同案有权节点并核版本，原事务内调用 Evidence、目标、节点、事件与审计，最终再检查 Case/Consent/Compliance/Safety。变更复用幂等外层和原交易。以并发、失权及中途故障对账每个写入面。 | T1326/T1329 |

## 基线证据

Stage 1 基线证据已保留。Planning AI 2 在冻结 Head 用另一套隔离 PostgreSQL 18.7、pgvector 0.8.7 应用 86 个迁移，真实 TCP HTTP 复验 1/1。8,000 单元保存及原键重放均为 200，8,001、单条双字段各 4,000、两条累计超限为 500，满量中文的 3,122,356 B 为 413。受影响的 Evidence、目标、节点、事件、审计和幂等记录逐项对账，原记录仍可读。这是旧行为复现。

## 共窗判断

#426 已在 Main 准入 089 与 090，091／093 见 [#429](https://github.com/pyxm1618/xiaoshuyin/pull/429#issuecomment-7639393654)，092 留 038，#428 的单一准入是读取文件。094 是本案新增的精确迁移归口。034／012 的 A1001 入队同样有 `scene-runtime-repository.ts` 下游改动，现有差量在节点完成事件 ID 回传，家庭联盟正文定位与读取在独立的查询接缝。各席可并行推进，单一合并窗口核对同文件和 089–093 后的升级。规划阶段的 EXACT 条目独立，合窗时须复核实际差量与最终 Head。后续实现、Audit 2、正式 CI、发布与运行状态分别取实际证据。
