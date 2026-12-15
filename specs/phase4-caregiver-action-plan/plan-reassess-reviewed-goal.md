# T007 增量计划 · Phase 4 · Mode B / 1

依据 [冻结规格](spec-reassess-reviewed-goal.md) RG01–04、V1-C11、V1 技术设计 §§6.7–6.8 和 [原合同](contracts/caregiver-review-complete-engineering.md)。仅评估 REASSESS。证据与边界见 [分析](analysis-reassess-reviewed-goal.md)。

1. RG02 在新增迁移中以 CREATE OR REPLACE 保持 app.complete_caregiver_case_review(text,text,bytea,text) 的参数、返回、所有权、ACL、SECURITY DEFINER、固定 search_path 与原实现。仅改 076 第 948–952 行 REASSESS 的 GOAL 成员条件。保留独立锁定查询和全部失败分支，包括 FORMULATION 和 PLAN_VERSION 命中。按已锁 goal.review_state 穷举，CURRENT 要求原含 storageId 的精确成员，NEEDS_REVIEW 要求集合中不存在任何 GOAL 成员，其他含空值一律拒绝，沿用 P4R09。以显式真值判断避免 SQL 空值放行。严禁用 A3000 来源、内容、时间或旧审计替代当前权限及专业判定。
2. RG01–02 保持原鉴权、同意、披露、Case 版本、Safety、规则和签名。按原 Case、Review、本人方案、关联方案、干预、任务、问题理解、目标、日程、作业顺序预锁，保留排序与 NOWAIT。更正传播与完成均锁同一目标。先更正则按锁后状态重新计算，先完成则后续传播不重复标记，冲突沿原失败处理。失权按原事务守门重核，不在专业判定后增加反序锁。
3. RG03 锁定唯一 ACTIVE/CONFIRMED Goal，逐项核存储 id、逻辑 id/版本、本人保存确认、家庭案与问题理解版本。普通 CURRENT 仍要求精确 GOAL 在集合内。仅 RG02 成立且其余依据满足时允许 NEEDS_REVIEW 缺席，禁止修改目标、增发审计或计入效果。保持签名集合、提交重算和实际效果一致，另核必需消费者完整性。完成历史、Case 单次转换、审计、回执在同一事务结算。
4. RG04 重放只按原权限重新披露。验证旧方案停用和 Assessment → 呈现及确认问题理解 → GOALS，不放宽已确认目标保存限制。其他动作、协议和专业规则不变。

仅准入 phase4-caregiver-action-plan 的 EXACT 路径 db/migrations/105_phase4_reassess_reviewed_goal.sql。基线止于 100，101–104 由其他工作线占用，编号不代表业务依赖。不得改历史迁移。PR 1 正式合并且 Owner 授权生效后才可实施。
