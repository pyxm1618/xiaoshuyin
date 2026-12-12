# Requirements Quality Checklist: Slice 38 — 本人主动回访安排导出

**Feature** [spec.md](spec.md) · [plan.md](plan.md) · 2026-12-12

## Traceability

- [x] CHK001 五条 FR 与 U18、V1 原 Authority、088 正式读取逐项对应。
- [x] CHK002 导出范围只复用已有事实及当前可披露语义。
- [x] CHK003 AS1–4 有实际 HTTP、PG18 和任务证据。

## Scope

- [x] CHK004 一案一条安排及一份可打开附件，实际创建、取件和过期清扫。
- [x] CHK005 仅当前本人三字段，无其它成员、正文、模型或运营流程。
- [x] CHK006 唯一新增 096 EXACT。Phase4 原 owner 和 #425/#436 保留。

## Product Fidelity

- [x] CHK007 CONTINUE 由既有实际路径生成，复用其同事务完整权限。
- [x] CHK008 选择过时、无权、缺文件、到期和故障均真实可见。
- [x] CHK009 READY 依真实提交，不提前承诺取件或延长旧期限。

## Architecture and Boundaries

- [x] CHK010 现有 API 与私有 PG18，无通用导出平台。
- [x] CHK011 全为确定性原事实投影及截止判定。
- [x] CHK012 已核应用/数据库权限、最小审计、原幂等和文件生命周期。

## Verification

- [x] CHK013 有真实附件、普通角色、TCP 和 088 上游证明。
- [x] CHK014 精确比较 089/092/#438 和 088 原行为。
- [x] CHK015 真实上传开放前需应用正式 TTL、部署恢复实测及 §19A.5/V1-X13/X15。

## Review Decision

- [x] CHK016 工程范围无待裁决产品规则。正式 TTL 依 §34.1 待真实开放阶段确定。
- [x] CHK017 同一窄小副本从已批准读取到实际取件，可独立审核。
