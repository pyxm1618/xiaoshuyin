# 039 维持期重登与同条复盘历史增量 Spec

2026-12-15 · Planning AI 1 · Specify、Clarify、Spec Freeze。

## 1. 冻结范围和依据

Phase 5 的 002-case-core 039 承接 Phase 4 T007。仅在原计划 FR-1、FR-4、AS-1 内追加两项读合同，继承其余冻结要求。依据 V1 产品 §2.14、C03/C09/C13/C28、V1-X07（两年、五年受控时钟下按授权找回历版 Plan / Review，旧信息不自动成为当前事实），V1 技术 §§7.3、9、25、29.4、595–607 行。无新增专业判断、写入、授权用途、通知、040/041 或发布决定。

| 输入 | 绑定身份 |
|---|---|
| Main / #461 候选 | 3ae6eecf3d0ff5bcdfaed483ae61a4920ecffa93 / 26426f131a83dd659bc053ad72a0a6ca95c4dace |
| 原 maintenance-transition/spec.md Blob | 95dcbe492fecee15c9c48b264c6d824813ecc00e |
| 总产品 / 总体技术 Blob | 97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29 / f2e1589e3f87d1970f5ce342887fc7d3bf95dee4 |
| V1 产品 / V1 技术 Blob | 139cbe39153fcc5303b46a9d0f2b77e37a547030 / 6e4f449bffb4aa776479b9ffbd82b9bf493113a2 |

## 2. 已澄清的合同

RH-1 成人无本机缓存重登，仅显式 GET /api/v1/cases/{id}/reviews?view=FULL_HISTORY 可新增省略 planVersionId 的方式。默认查询、MAINTENANCE 仍须精确 ID。明示 ID 历史保留原有范围、排序和定位语义，不套用新增主案条件，不替换错误 ID。

省略时仅限本人当前家庭 OPEN 主案 MAINTENANCE。同一 CASE_READ 事务内用 062 单案 ACTIVE 唯一约束定位本人 CURRENT 行动计划，以精确 ID 进入 076 受保护的签名历史读取。先核验原始快照，再做披露投影。必须唯一匹配 101 已结算的同案、同当前 caseVersion、同 planVersionId、本人 CASE_OVERALL 的 version 2、nextAction MAINTENANCE 记录及同 review id 的 v1。结算依据为 101 写入和事务提交约束下持久化的完成快照，不能从阶段单独推定。缺失、歧义或版本不符即拒绝。禁止依赖会过期的 app.read_case_maintenance 来定位历史。仅返回获准历史、精确计划 ID 和原案版本 ETag。

RH-2 仅 FULL_HISTORY.items 对自然到期的维持 v2 返回严格四字段 {id, version:2, completedAt, state:'COMPLETED_BASIS_EXPIRED'}，取原完成记录，保留同 id 已授权 v1。明示和省略 ID 采用同一披露规则。完整核验身份、会话、家庭、案、计划、同条 v1/v2、Safety、同意、来源及当前访问权。逐项核对保护观察，只有曾有效且至少一项有效期截止时间不晚于数据库当前时刻，唯一失效原因为自然到期，才允许该标识。不得提前跳过其余来源。撤权、缺失、异常、尚未生效或混合失效沿原拒绝路径，禁止将通用拒绝转换为标识。

仍有效时用返回 ID 精确读取原 MAINTENANCE，重验当前权限与案版本，沿用 retainedPractices、checkpoints、relapseSignals、reentryConditions，不推算观察日期。过期历史不得恢复当前事实、当前建议或命令重放资格。

## 3. 验收与冻结

RH-AS1 真实 HTTP + PG18 从 039 进入维持，无暂停或预约依赖，清空客户端状态重新登录。验证省略与显式历史等价、有效时精确取回做法、下一观察点与回来条件。覆盖默认缺 ID、错误 ID、非主案、错阶段、错人、错版本、无匹配及两读间切案或撤权。回归显式旧计划历史。

RH-AS2 验证到期前、边界、之后及 V1-X07 两年和五年受控时钟。以重新获准会话验证两种历史入口，断言原 v1 与严格四字段 v2，当前维持和重放仍拒绝。覆盖到期叠加撤权、来源改变、缺 v1、非法时间。核对 OpenAPI、生成类型和运行时等价。合成验证与真实微信联验、发布分开记录。

Spec Freeze 冻结 RH-1、RH-2、RH-AS1、RH-AS2，无待决产品分支。由 Planning AI 2 以本文件精确 Git Blob 绑定增量计划、检查表、任务、分析与 Audit 1。Planning Freeze、Owner 开发授权和独立 Audit 2 分别记录。
