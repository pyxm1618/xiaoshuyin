# MD1–4 · R4 路径补正与独立 Audit 1

基线 9f49988d430c2767e6e83eafa0369fff71f09fb2。有限复审 PASS，冻结本补充。承接 Plan 3d7ff33bdbd8a67b7c1e94c1bce5cd855bbfc267 和 Audit 1 dbede6778daa06d9eb79a469ab5be38d068838ae。仅补正 Plan 第 4 项及 Analyze 的生产路径计数，MD-T1 同步适用。原六路径保留，另用 packages/domain/src/repository.ts（基线 Blob aa0295e50be7194c8b57586f1109893e3f2b6a62）。既有 EXACT SHARED 含 001-family-identity-core，增授零。实施时在 .specify/change-bindings/001-a2001-model-purpose.json 的原 implementationPaths 补此一项。

scripts/guard-static.mjs R4 禁止 apps 直接查 consent_records。唯一新增仓储职责是执行原 Plan 第 2 项的单条参数化只读查询，保留本人、账号、家庭、案、用途、原链及直接后继条件。沿原服务验权后的同一受限事务传入 Tx，不另开连接、不设置上下文、不写入。服务仿 routes/messages.ts 的工作区相对导入方式，从 ../../../../../packages/domain/src/repository.js 仅具名引入该读取函数。禁止公开转出、开放包子路径或引入写原语。110、角色、RLS、原合同和其余冻结项不变。

MD-T1–3 仍须验收。追加静态 R4、tests/domain/package-boundary.test.ts、变更治理及 PG18 受限角色零写入核验。本次仅审规划，不代表实施或联验通过。
