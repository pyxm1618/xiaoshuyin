# Requirements Quality Checklist: Slice 35 — CONTACT_SELECTION

**Feature** [spec.md](spec.md) · [plan.md](plan.md) · 2026-12-26 (UTC+08)
Private planning increment. 下列为最终组合的验收项，不由已审私有源码或本次新增文档替代，暂不勾选。

## Traceability & Scope

- [ ] CHK-CS-01 U19/V1-C26、产品 §22.2、技术 §6.6 和原 R-01 比对精确；现行 Authority 与旧冻结及两份 binding 未变。
- [ ] CHK-CS-02 仅显式旧 URL 新视图，默认和原写合同保持。无新权限、用途、迁移/状态、专业规则、自动联系或运营结算。
- [ ] CHK-CS-03 真实源明确 absent 不上线，不把合成 source 或合成资格当运营/专业批准。

## Product & Authorization

- [ ] CHK-CS-04 冷读真实同案两条 ACCEPTED 可按真实可披露服务和发生记录准确选择，原 POST 单项真实推进 CONTACTED 而非 CONNECTED；原版本、幂等、重放无重复。
- [ ] CHK-CS-05 仅经过原 C3 当前指定 EXCEPTION_SUPPORT 和严格许可的当前 Staff，服务/证据/身份精确同一 scope；不显示家庭名、联系方式、正文或私密材料。
- [ ] CHK-CS-06 核实际发生时间、真实 ATTEMPTED、许可/撤权与释放边界；无源或不知权限/来源 503，确认合法空才 200 空列表；原未授权遮蔽，无业务写入或真实外联。

## Integration & Verification

- [ ] CHK-CS-07 旧 GET strict 四字段原样；精确可选 view selector 与严格 anyOf 两成员及空数组，原冻结 strict checker 仅在确证增量后剥离该增量，其它旧合同无变化；同源生成两件。
- [ ] CHK-CS-08 原私有源码精确身份及已有定向真实 PG/HTTP 独审证据与最终集成净差区分，合成按实际范围补验；测试无缺源假成功。
- [ ] CHK-CS-09 现有 EXACT owner、共享生成唯一 writer；最后以真实 product diff 定义 change binding，实际 G1、正式 CI、独立审查及合并窗口均绑定最终准确提交/合树，主线不动。
