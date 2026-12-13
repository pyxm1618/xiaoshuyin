# A2001 M 有限冻结差量

实际工作树 /Users/milushangdi/.codex/worktrees/s012-a2001-metadata-read/xiaoshuyin
，分支 feat/s012-a2001-metadata-read，Base c2d5369e56aa3808a75a52bb9dc153afaa637d65。统一后端 012 执行线为此工作树唯一写者。#442 保留其原独立工作树，两候选不互改，后合方同步实际 Main 并复核共享差量。

继承 #337 内 001、003、010 回签及 038 窄生命周期结论 7665170875。PENDING 和仅接手不产生删除或使用许可。不增加权利表查询或产品判据。

- 应用入口 `readCurrentA2001FirstAnswerMetadata(input: Omit<AuthorizedCaseReadInput<...>, 'callback'>)` 放在现有 digital-use-assessment.ts。通过既有 withAuthorizedCaseRead 闭包独立证明会话、Account、Person、当前 Family、CASE_READ 和同事务 family/member/case 锁及释放时限。现有 CASE_READ_ASSESSMENT_SCENE 和 CASE_RESPOND_ASSESSMENT_SCENE 都通过才读取。复用 OPEN/PRIMARY、普通进度 Safety 及 bound Assessment Policy/Consent 时限，至少将实际政策 expiry 注册到既有 release fence。先 Case 后 Scene 节点。沿现有 current first-answer 问题与 visit 判据，不查询全文 Evidence、历史来源或 W challenge。输入不允许 caller 自行提供 Case/visit/期限/授权结果。
- 仓储入口 `readCurrentA2001FirstAnswerMessageId(tx, slot: Omit<A2001FirstAnswerLinkInput, 'messageId'>)` 只在现有 scene-runtime-repository.ts 投影 exact message_id，按 node、visit、caregiver、family、case、caseVersion、questionVersion 逐项匹配。随后复用 003 getDialogueMessageReceipt 精确 actor/Person/Case/Family 取 recorded_at 并确认 NON_INITIAL。失权、过期、错 slot、INITIAL、旧访次和缺记录均不给成功 DTO。实际 SQL/连接失败保留原错误。同步返回 metadata-only 结果交调用方，既有事务边界核对后才可释放。
- 输出只含 Account/Person/Family/Case 当前身份、Case 版本、node/scene/package/visit/caregiver/question 身份、exact messageId、recordedAt 与已签不可变合同标签。无 session secret 或 raw token，无摘要、正文、正文 hash、source availability、TTL、permission、dispatch、HTTP 或迁移新增。
- 唯二生产路径为 apps/server/api/src/services/digital-use-assessment.ts 和 packages/domain/src/scene-runtime-repository.ts。验证使用真实普通角色 PostgreSQL，覆盖正确当前槽、精确他方身份、旧/错 visit、Case 版本、INITIAL、相同事务的两种合法重入互锁、现有授权和策略到期，以及 SQL 不读取正文。合成业务门只用于合成夹具。

本文件固定实际写者与签名边界，供有限独立 Audit 1。未签字前不写入 M 生产路径。

独立 Audit 1 通过。实际实现留在两条生产路径。003 receipt 只在域包内部导入，由仓储返回已验证的 messageId 和 recordedAt；应用服务未新增通用消息读取入口。
