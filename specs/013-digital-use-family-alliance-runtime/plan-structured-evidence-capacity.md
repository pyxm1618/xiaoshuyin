# 家庭联盟结构化证据容量｜Plan

Phase 2 · Mode B · [冻结 Spec §30](spec.md#30-家庭联盟结构化证据容量定向修正) · [规格冻结记录](https://github.com/pyxm1618/xiaoshuyin/pull/430#issuecomment-7639519789)

保存家长按现行合同提交的完整日志及同源评估、进度和备注。以 V1-C02、V1-D12、V1-D14、A3112 原表、V1 技术设计 §§5、7.0、7.2、7.4、29、38 及 003 的 Evidence 来源、更正合同为依据。

## 003 · 原文与持久化

- 013 服务在各既有 schema 解析后，用当前代码选出的规范节点和来源种类生成来源键。有限集合为十个现行进度节点的 `progress` 和 `progress_note`、九个现行可行性节点的 `feasibility`、十个帮助节点的 `help_note`。以现行 Manifest 和节点角色核对整组，不按数字推导，例如运动帮助为 A3033，A3081 只保留既有历史。A3000 继续走普通 Evidence writer。
- 在 003 的 `recordStatement` 内接纳 Scene 服务传入的有限来源上下文，复用原身份、个案、用途、Person、来源、确认状态、时间、supersedes、审计和失效链。保持原普通陈述接口及其 8,000 单元校验。存储决策量的是原 `DUFA:v1:<来源键>:` 和 `canonicalJson` 拼接后的 JS UTF-16 长度。旧边界内保存同样的内联原文。超过时为原父陈述额外保存完整的同一串文本，父行只存与陈述 ID 和来源键相绑定的服务端标记。按现行规范化值生成一次正文，保留键、值和数组顺序。普通陈述没有创建此标记或扩展的权限。
- 094 用 003 所有的私有表 `app.assertion_structured_bodies` 保存 `assertion_id uuid PRIMARY KEY REFERENCES public.assertions(id)` 与不可变 `body text NOT NULL`。启用 FORCE RLS，继续使用遵守 RLS 的 migrator 所有者与运行角色。运行角色只经具名、精确入参的受控调用使用扩展，表级读、写、更新和删除权限均不授予普通运行角色。锁定定义者函数的 search_path、撤销默认 PUBLIC EXECUTE，并沿现行事务核对真实会话中的 Family、Case、账户与 Person、服务用途和允许的来源键。写入口仅接受同案本人 `STATEMENT/SELF_STATEMENT`，来源人与主题人均为该操作者。正常父行及历史仍沿原接口读写。
- 数据库对保留标记和父子配对做提交期完整性检查。只允许有限类型相符、按同来源键编码的有效全文，判别内联边界时与 JS 的 UTF-16 单元一致，尤其计入非 BMP 字符的两个单元。保留标记与同 ID 扩展构成一体，拒绝孤儿、别案/别家庭父行、不合格父行、短文误入扩展和重复插入；一对一正文无更新。用同事务写入的精确节点完成及 Evidence 引用核实所属来源，普通 writer 不因猜中标记或引用而获得能力。既有版本原地保留，迁移验证历史内容不会被误判为新内部标记。
- 更正沿原锁序和 supersedes，核对家、案、本人、来源键和当前性。内联至扩展、扩展至扩展、扩展至内联均产生新陈述，同时保留旧 ID、正文、确认态和历史。该来源之外的普通写入无权更正受控标记。同源配对、原有锁与版本检查一起阻断双当前。扩展失败沿原事务回滚。应用回退不得把存量扩展当原话或删表，先保持数据库与可读版本兼容。

## 012 与 013 · 入口、投影和事务

- 012 只在现有 Scene 响应 POST 的解析前识别 Fastify 已解析的规范 `nodeCode === 'A3112'`。该共享路由的 8 MiB 传输预算只对这个节点生效。保留默认 parser 和原鉴权次序，按原预算对其他节点的 Content-Length 和逐块实际字节执行同样的 413 约束。若使用 route-local preParsing 包装流，必须保留背压、原字节计数与长度校验，限制后按既有 413 正常结束，不缓冲第二份全体、提前断开造成漏回执，或按 query/header/raw URL 判断。其他路由从现有 parser 取得原预算。现有状态和响应模型继续使用，应用验证 413 及原错误体。
- 013 在 schema 解析与原节点判定后，检查本次受影响结构中所有能进入规范正文的值，含嵌套数组、每条时间、叙述与备注。U+0000 或未配对 UTF-16 surrogate 得现有 422 `SCENE_RESPONSE_INVALID` 和可操作的无效字符提示。现有家庭联盟编排的错误转换会丢弃来因文字，新增分支只对该明确的字符验证失败设置固定公开提示，沿现有响应形状，正文与原字符不得进入错误或日志。正常成对 emoji、中文、引号、反斜杠和换行逐值保留。保持既有字段长度、条数、修订、UNKNOWN／DECLINED／CONFLICT 等状态及验证语义。
- 012/013 在现有查询文件增加有限现行来源定位，使用已经核对的 Family、Case、Person 和服务端来源键，按精确标记或前缀返回 ID 和原来源元数据，不批量载入正文。普通 `listCurrentSceneEvidenceStatements`、`getSceneEvidenceText` 等文本读不把内部标记当作原话。需原文时，在获准 Scene 事务内按 exact Evidence ID 和来源键读该次所需的当前或历史正文，校验同一家/案/本人及调用用途。保留已有内联读语义和 Scene 已有结构化投影。缺失、不匹配、用途不符的关联按现有错误处理，禁止以标记或部分结构替代原文。
- 请求继续使用原 Case、包、节点、选择与目标版本、节点可达资格、Consent、Compliance、Safety 和已有原键/同键冲突语义。A3111 前置和历史 A3081 不改变。只在原事务写入 Evidence、目标版本、节点、Case 事件、审计和幂等成功回执。重放返回原提交回执，不新增陈述。失败维持上次可读版本。日志、事件和审计继续只携带原允许的引用和元数据。

## 归口与接续

| 归口 | 文件和接续 |
| --- | --- |
| 003 | `packages/domain/src/evidence.ts`、`packages/domain/src/repository.ts` 沿原归口与生产导出边界。唯一新增 EXACT 为 `db/migrations/094_family_alliance_assertion_bodies.sql`，独占 003。|
| 012 | `apps/server/api/src/routes/digital-use-assessment.ts` 的按节点解析前预算。|
| 013 | `apps/server/api/src/services/family-alliance-semantics.ts` 的来源、结构校验、原事务接线，以及已登记的 `apps/server/api/src/services/digital-use-family-alliance.ts` 中保留该 422 的固定纠正提示。|
| 012／013 | `packages/domain/src/scene-runtime-repository.ts` 的窄读和通用读防护，在联合候选内按 013 变更绑定登记。与 034 的 A1001 交接同文件，位置和业务来源独立，集成时核对两份实际差量并回归。|

同一联合实施 PR 分开记 003／012／013 的精确文件绑定和测试责任。先定 003 原文与 013 来源键接缝，012 的独立传输测试可并行，随后联合验收。089–093 沿各自既有归口和合并顺序，094 前序实质落地后再验证组合升级。最终须经正式检查和新独立 Audit 2。[Checklist](checklist-structured-evidence-capacity.md) · [Tasks](tasks-structured-evidence-capacity.md) · [Analyze](analysis-structured-evidence-capacity.md)
