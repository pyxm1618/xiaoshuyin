# Requirements Quality Checklist: Slice 38 — 办理人接手范围核对

**Feature** [spec.md](spec.md) · [plan.md](plan.md) · 2026-12-12

## Traceability

- [x] CHK001 FR-CLAIM-01–06 映射 U18、V1-C 及现行技术章节。
- [x] CHK002 兼容首组与 C3，Authority 继续统领产品与技术。
- [x] CHK003 AS1–4 对应 [Tasks](tasks.md) 中可观察的证据。

## Scope

- [x] CHK004 遵循已知且已获准分派的确切 Case。
- [x] CHK005 PENDING、历史接手和后续实际办理明确分立。
- [x] CHK006 唯一新增 EXACT 为 092，沿 038 既有 089 路由与数据 owner。

## Product Fidelity

- [x] CHK007 保留 A/010xx 与原接件流程。
- [x] CHK008 空态、迟到权限、过期、同键、竞争和失败可分别真实验证。
- [x] CHK009 申请人经首组新会话路径核对确实发生的时间。

## Architecture and Boundaries

- [x] CHK010 使用现有认证、C3、RLS、审计、幂等、迁移和生成合同。
- [x] CHK011 决策由确定性权限及结算事实支撑。
- [x] CHK012 089 原表级 SELECT 的新增列可见性已纳入列 ACL，Staff 目的与 Household 分开。

## Verification

- [x] CHK013 覆盖 C3 实际分派、新会话 HTTP、正常角色及隔离 PostgreSQL。
- [x] CHK014 按实际合入 089 比对前驱元数据与合同，旧断言保留。
- [x] CHK015 记录真实锁等待与事务阶段、角色、CI；生产开放依起效授权。

## Review Decision

- [x] CHK016 冻结范围内无待裁决需求；089 的实际受理在运行验收前落实。
- [x] CHK017 独立冻结一项窄 Staff 受理，不包含未分派队列或实际删除。
