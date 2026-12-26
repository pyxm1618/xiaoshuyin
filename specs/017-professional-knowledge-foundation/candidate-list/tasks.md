# 本工作包，只推进一条可用读取
- [ ] A1 独立核实边界、目标路径归属与两原owner、资格分离、元信息可辨、当前授权/交错顺序、查询只读；若需收窄，先更新具体差额，未审不写。
- [ ] T1 基线红：隔离PG + fresh Account session +现有真实专业候选合成导入，记录目标HTTP 404。源定位 tests/professional-knowledge-mutations.integration.test.ts（真实基表与前后revision），tests/integration/staff-authority-routes.test.ts（实际Staff授权）。不引入真实人员、家庭、文献/正文。
- [ ] T2 017 单写者：域repo元信息投影与当前有效来源快照的精确sourceCount（沿同version MAX(knowledge_revision <= 当前revision)）；在既有服务沿wall-clock、签名session、Staff证明和RLS，未通过不导出结果；C3真实Staff HTTP、schema/command、无store；不调用任何create/edit/review/publish等变更路径。
- [ ] T3 真个人登录与拒绝矩阵、两事务授权/截止、分页、r1=2→仅状态r2=2→新快照r3=1及未来revision/其他version排除、真无登记0与故障拒绝、敏感哨兵、零持久变动，保存被测commit/tree/普通PG版本与实际行为。不得把合成GLOBAL角色称真实专业审核资格。
- [ ] T4 单一shared composer完成真正latest集成基线的双owner binding、共享 OpenAPI 和 G1；持久source回读SHA，独立A2。正常官方PR/CI/合并另行获准，不动Main/旧Draft/生产。
- [ ] 运营可在合同侧先规划文案“专业内容候选版本 / 专业资格及可执行审核操作尚未核验”；无审批按钮，不写“我的待审”。实际跨端以新的正式真实契约、授权合成fixture和网页版流程独立验，不把参考fixture或规划状态冒充跨端PASS。
