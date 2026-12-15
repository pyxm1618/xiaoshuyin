# 001 本案本人决定发现 · Analyze

基线 d3108f12760dc1a606dbd6375db6f7268f26d7a9 至 e2b4d30ed5287e6754cc58dd6f09fbe22d3e65e3 仅增本 Spec。与原冻结基线对照四权威、规则及 MP 规划未变。沿用 Spec 所述隔离复现，本次为代码和规划复核。

- MD1 → T1。旧集成用例在重登前即保存 grant.json().decisionId，无法证明无缓存恢复。服务 view 无 id 时先走 currentSlot，已占槽转 409。app.read_mp_decision 依赖 id 或题位且 LIMIT 1，不适合发现。新入口不修改原 409 或猜测原题。
- MD2 → T1/2。110（Blob 6f4e29c4515df9c1d3079a614a4ab2e58397ac97）中 app.mp_actor 核成年、非未成年模式、家庭创建人等既有限制并建立事务内案上下文。model_own_only 强制隔离，专用角色已有 SELECT。沿用原持续管理边界，不把同家庭其他成人自动纳入。原 view.revoked 包含撤回事件自身，不能用于直接后继标志。原 decidedAt.toISOString() 毫秒精度不能代替列表原始时间。
- MD3/4 → T2/3。发现无权替代精读或写入。多链不靠位置选取，当前链头不证明可处理。原 MP 合同 Blob 43b321f65a76509bfa2cc61bfd46413611e1b9d8，现检查器严格校验双分支，需保留原比较并独验新增分支。六处生产文件已列入 001-a2001-model-purpose 绑定及 #472 权限，增授零。既有业务实现未审定通过，前端真实交互仍须单验。
