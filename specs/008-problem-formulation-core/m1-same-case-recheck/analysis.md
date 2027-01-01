# 008 Analyze — 预审准备
M1-PF-01–05 都有负责的 C01 task 与正反例。M1-PF-03/05 的“真实可达”由 012 read/action、前端具体业务组件与现权回读证明，此组不能凭内部函数存在签完整验收。
原 service 内部 resolve 仅公开给服务、计算 hash 后拿 slot，再取得 Family/Case/formulation；处理 material-change 已持唯一状态写入 helper。旧 material-change 把变化字段合并进旧内容，并检查旧来源合法访问和新内容有效性；并不证明可让 Scene 自己写后继。新动作必须固定用户请求不随 recompute 改变、内部生产者计算完整当前候选、保原 helper 权责。仅同案 current refs 不能代替关联的替代链。
本组计划不要求 Owner 决定内部方法命名或测试并行；适用 Spec Freeze、Planning Freeze、开发授权、独立审计与合并均分别记录。原 integration 与候选 #526 的核心及指定测试 blob 一致故 C01 可独立推进；M1 全验收不因此提前。没有正式冻结/授权即不实行。未获得新专业/法律/生产授权不得绕过。

C01-R4 独立复核要点：来源分类是原 M1-PF-02/04 的实现义务，原计划误把家庭审计读取放在服务层；准确 domain path 已由 008 获准，修正不变更产品 Spec 或身份政策。SELF_IDENTITY 仅核本人已认证会话，不得读家庭资源；测试分开证明政策与时间语义。真实人工追加样例不能仅 409 后报告恢复。旧正式计划/结果不可覆盖，另登记四个精确修订 Blob/独立 Audit1/适用授权后实施。

新精确 Spec Freeze 9e37448e 有真实手工追加/重叠澄清；原 #527 的已证明 C01 及 R4 记录不重造，C02 补真实合法续办而非仅 409。采用旧自动底稿与真实人工版本和审计三方确证非重复独立增加；原来源仍需现权、完整 provenance 不能从现在的 user_response 或数组位置猜；无法自动合并但可依法续办的分开核对由 012 新意图投影，唯一 008 新 PRESENTED 后继仍受原 gate，前端不选择 clinical conclusion 或 phase。现权不可继续的真实拒绝保持。程序范围仍为已授权 008 service/domain；局部读取投影与真实临床/产品判断分开。
