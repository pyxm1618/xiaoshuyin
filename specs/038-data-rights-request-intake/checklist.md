# Requirements Quality Checklist: Slice 38 — 本人删除申请与回执找回

**Feature** [spec.md](spec.md) · [plan.md](plan.md) · 2026-12-12

## Traceability

- [x] CHK001 FR-001–006 和 AS1–5 均定位到 U18、相关 V1-C、技术 §9、§28、§34.2。
- [x] CHK002 保持四份 Authority 和数据生命周期规则，首组锁定待核接件。
- [x] CHK003 [tasks.md](tasks.md) 覆盖每项验收的可观察结果。

## Scope

- [x] CHK004 其他成员、Staff 办理、范围核定、删除及恢复是后续工作。
- [x] CHK005 POST 使用当前可访问的同案本人来源，本人独立权利读取仅限既有申请。
- [x] CHK006 089、三项合同与共享路径均有精确边界。

## Product Fidelity

- [x] CHK007 #399 产生真实原消息引用，模型运行失败与已保存消息能同时成立。
- [x] CHK008 错配、未知、失权、拒绝、空集合、真实待核、键冲突及故障可区分。
- [x] CHK009 换会话无需旧编号，受理与状态均以持久事实为准。

## Architecture and Boundaries

- [x] CHK010 沿用认证、Zod、统一授权、RLS、幂等表、审计表与生成合同。
- [x] CHK011 按确定性规则执行，AI 只有既有上游运行状态。
- [x] CHK012 常规身份与权利用途分立，主体事务重检、Case 失权阻断 POST/重放、合法本人只读既有申请可分别验证。

## Verification

- [x] CHK013 有真实 HTTP、正常角色和隔离 PostgreSQL 18 的验收路径。
- [x] CHK014 原迁移、默认身份 API 及旧测试保持，R6 例外限定单表与两个路径。
- [x] CHK015 DB、迁移、原始来源、并发及回滚须实测；真机、真实家庭和完整 V1-X13 走原阶段。

## Review Decision

- [x] CHK016 规格内无待澄清需求，正式准入与实施授权依次办理。
- [x] CHK017 一项本人写入与两级本人只读，复用既有基础机制。
