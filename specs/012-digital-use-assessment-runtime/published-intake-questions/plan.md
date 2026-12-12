# 01002／01003 精确发布消费 | Plan

## Technical Context

保留既有 Scene GET、节点 POST、Scene recovery、授权、Evidence 写入与幂等。#339 仅交付 A1001，沿用其 schema 单源与回归矩阵。#354 交付内部发布及 Staff 锁。D6／017 独立负责真实资格、批准来源、撤下时序与操作人员授权。

## 发布登记和顺序

D6 按节点创建两份实际候选，以完整题面及 A–F 选项内容哈希、来源集合、独立内容版本和适用用途核对。017／D6 在现有 Scene v1 binding registry 登记实际候选的 `knowledgeId, semanticVersion, contentHash, sourceSetHash`，并提供仅匹配该节点和用途的精确映射。同一节点出现多个可用候选时拒绝歧义。先登记，再由既有 `releaseKnowledgeVersion` 执行 exact Scene binding、资格和批准检查。预登记只是允许发布程序验证候选身份。消费端仅在定向选择与活跃的已发布记录、资格和批准均匹配后披露题面。无实际身份时空配置保持不可用，测试注入合成候选。替换版本遵守现有 successor／retire 流程，禁止修改旧记录冒充新发布。

## 消费、保持事务边界

- 012 GET 在现有个案及节点可达校验后只对两节点消费真实批准题面。保持既有 envelope 语义与失权遮蔽。现有 GET 为 RR，#354 guard 仅支持 RC。两节点需要专门的同连接 RC 分支，锁定能保护 Case 与 node/recovery envelope 的现有 owner 边界，验证与投影随同一受保护事务结束；其他节点继续原 RR。用 no-store 及现有错误语义表示不可用或短暂冲突。
- 012 POST 保留现有两题业务 schema，将具名 schema 移到共享合同供编译时使用；通用 request envelope 保持兼容。两题新写入需要从读面取得的发布身份，按节点、场景结点版本和用途精确重验，在幂等哈希中加入两题专用身份而不改变其他节点或无该字段的历史命令哈希。合法旧回执继续只读重放。新写入缺版本／失效拒绝，拒绝时无业务副作用。覆盖普通提交、01003 问题定义 handoff 以及已允许的恢复支路；原章程授权、顺序和 Case／Node CAS 继续生效。
- 复用 `withInternalPublicationUse` 的同一 RC 连接、owner 锁在前、短事务、无阻塞追锁、异常整笔回滚、提交后才对外投影。先预检现有 owner 锁序，确认取得这些锁后才进入 protected callback，覆盖 Evidence 与幂等账本的最终提交边界。内部 guard 只担保内部发布与 Staff，外部资格／批准撤回须 D6 提供真实可执行的 current/revoke/use 合同。不能证明时只允许合成机制环境验证，产品状态明确不可用。不用咨询师原稿授权替代独立审核发布。
- 维持 `recovery.correctionTargetNodeCode`，拒绝随意重新开放。外部用同案和最新节点版本重新读可达题，使用新发布标识补答。别的节点、01000、同 Case 的其他专业资产不受新规则影响。

## Structure and Ownership

Mode A，限已有路径。012 负责 `apps/server/api/src/routes/digital-use-assessment.ts`、`services/digital-use-assessment.ts`、`services/digital-use-node-response.ts`、`services/digital-use-node-semantics.ts`、`packages/contracts/src/digital-use-assessment-schemas.ts`，按差量登记共享 OpenAPI 与生成件。017／D6 负责 `packages/scenes/digital-use/professional-knowledge-binding.ts` 及已有共享 `services/professional-knowledge.ts` 内需要的精确适配，后者仅在现有接口不足时改。现有专业发布 DB 及服务可复用，本增量无迁移、无新生产路径。如实证非增加未知路径或新授权机制不可行，先停止该接缝并核定归属及规划变更，不借任意 feature 申报。

## Verification

用已有 012 机制测试保留的 74 项基线对照新增真实 TCP／PostgreSQL 组合验收。覆盖实际两题合同、精确绑定、初始与恢复、普通与 F 优先、撤下和换版两个序列、故障原子性、旧重放、未知值、真实 D6 发布证据以及 01000 独立性。生成合同、候选变更归属和 CI 守门。真实发布与新独审按可核验环境及准确候选分别记录。
