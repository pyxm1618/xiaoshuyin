# 039 / 101 验证路径差额独立 Audit 1

独立规划 AI 2 于 2026-12-14 核对 #461 的 4aad79b06b155b00eee7e5e8fc1838fd63f1a7b9 及当前维护 HTTP 接线差额。原 analysis.md 对应的 spec、plan、checklist、tasks 四个 blob 未变。依据 V1技术设计 595 及原 FR-1、FR-4，本次仅补 plan.md 第 54 行的验证路径。

**PASS，限两处增量。**

- `scripts/lib/review-openapi-equivalence.mjs` 现有 GET 参数独立预期缺 MAINTENANCE，导致生成合同严格比对失败。可仅追加 view 枚举及四个独立预期分支。GET 绑定 planVersionId，POST ENTER_MAINTENANCE 绑定同版计划、v1 复盘及非空来源。两种 200 回读均须校验 v1 维护记录、v2 复盘、计划、Case 版本、进入时间及五项非空维护内容。保留旧分支及精确比较，不从待测生成件复制预期。
- `tests/integration/phase4-caregiver-command-authorization.test.ts` 的已有命令矩阵可追加 CASE_ENTER_MAINTENANCE。沿用真实合规读取、有效时允许、年龄未知拒绝且 CASE_READ 不受影响的原断言。该矩阵不替代受保护 HTTP 正例。

原计划已列的测试及 G1 库存可按实际新增用例补齐，不删减原覆盖。增量验收须核对 OpenAPI 严格等价、授权矩阵及原 101 定向实库结果。未新增生产路径或迁移归属，未授权 040、041 或真实规则启用。仍须 100 实际合入 Main 后核净差、独立 Audit 2 及正式 CI。
