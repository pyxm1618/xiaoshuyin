# Slice 36 · 家长重登后核对本人主动结案

**阶段**　Phase 5，Stage 1。Spec Freeze 以规划 PR 中记录的精确 Git Blob 为准。

家长曾明确结束原个案。重新登录后，家长从现有个案历史打开原案，可以核对当时记录的退出决定和确切时间。家长只需当前有效会话和原案 ID。

## Upstream Traceability

对账基线为受保护 Main `0936da22c0b6a08b42bef76d7ac9b20ae168c1b3`，Tree `305c3b97c7f44f28e47721dff15148d95cd61145`。下列原件与该基线的 [.specify Authority 快照](../../.specify/authority-inputs.json) 一致。

| 原件与 Blob | 本次适用内容 |
| --- | --- |
| [总产品需求](../../Docs/总产品需求.md) `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` §§7、8.6、18 | 用户可以退出。结案原因和生活结果分别保存，历史持续可追溯。 |
| [总体技术架构](../../Docs/总体技术架构.md) `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` §§3.3、5.1、13、15 | Case 承载连续历史，业务事实保留来源和时间，读取按现有主体、用途和 RLS 授权。 |
| [V1 产品需求](../../Docs/V1产品需求.md) `139cbe39153fcc5303b46a9d0f2b77e37a547030` §§2.12–2.14、17、23–24、26 | U16、V1-C03/C11/C13/C14/C18/C20/C21/C23/C27、V1-X04。可查看授权的结案历史，退出和生活结果独立，复发保留旧案。 |
| [V1 技术设计](../../Docs/V1技术设计.md) `6e4f449bffb4aa776479b9ffbd82b9bf493113a2` §§6.3–6.4、7.1、9–11、23、27A、28.3、28.11 | 沿用精确 Case/Family、当前已绑定身份、既有结案事实及受保护 Case 读取。 |

## Scope

- 本段承接原 [Slice 36 规格](spec.md) FR-006、AS-06 与 U16 的本人主动结案核对。一次读取只针对一个现有 Case，仅披露该家长本人已提交的 `USER_WITHDREW` 和原始关案时间。已通过现行 U20 命令另开新一轮时，旧案仍按同一规则读取。
- 原 #406 的真库 TCP 及独审已验证新会话下 `listCases`、`getCase` 和 `getCaseReturnSummary` 能找到同一 `CLOSED` 个案。两字段目前只随 `closeCase` 成功回执释放，重放需要原请求键。 [#406 最终独审](https://github.com/pyxm1618/xiaoshuyin/pull/406#issuecomment-7584789221) · [G1 原始报告](https://github.com/pyxm1618/xiaoshuyin/actions/runs/48534781173/artifacts/16402160157) · [原 TCP 测试](https://github.com/pyxm1618/xiaoshuyin/blob/0936da22c0b6a08b42bef76d7ac9b20ae168c1b3/tests/integration/case-caregiver-closure.test.ts#L86-L135)
- #415 修复成人资料生效时对结案及复发命令的判定。#416 修复结案会话到期的 HTTP 结果，已有 083 历史原样升级并能用原键重放。085 消费旧闭案的 Case/Family/版本来创建新案。对账时的开放 #425–427 覆盖复盘和生效方案、数据权利受理及 A1001 队列。 [#415](https://github.com/pyxm1618/xiaoshuyin/pull/415) · [#416 主线验收](https://github.com/pyxm1618/xiaoshuyin/pull/416#issuecomment-7607618558) · [#411](https://github.com/pyxm1618/xiaoshuyin/pull/411)
- 私有 Closure、Outcome 及其依据、其他结案理由、人员和工作人员信息、全面历史、正式前端和生产验收分别由现有权威和路径负责。原个案列表、详情和回访响应继续按各自正式严格合同供前端调用。

## Requirements

- **FR-WH-01　以本人和当前权限为准** [UPSTREAM: U16, V1-C18/C20/C21] 使用现有受保护 `CASE_READ` 核对当前有效的 Account/Person 绑定、Family 成员身份与 Case 管理权。只有当前资料有效、成人身份具备现有可验证来源、且本人就是原退出主体时才释放记录。沿用数据库授权事务与响应释放前的会话检查，并在可证明一致的授权边界内核对成人资料、本人及目标个案。客户端只提交 Case ID。
- **FR-WH-02　以原始结案事件为准** [UPSTREAM: U16, V1-C03/C11/C13/C14/C23] 从 083 的受保护 `CASE_CLOSED` 领域事件读取原 `metadata.reason` 和 `occurred_at`。083 的守卫和结算把该事件与不可变 Closure 的 Case、Family、原发起 Account、关闭版本及毫秒时间同事务逐项绑定。根据现有一对一且不可替换的绑定，当前已确认的 Account/Person 与事件中的原 Account 一致才视为本人。正向结果须核对唯一匹配事件、同一 Case/Family、`CLOSED/CLOSED` 且已释放 primary、事件的版本及理由。时间按原回执的 UTC 毫秒精度返回。结果未知时保留其独立含义，本视图只表达原退出。
- **FR-WH-03　按需读且只释放所需字段** [UPSTREAM: U16, V1-C20/C21/C23/C27] 在已有 036 路由里增加单案读取 `GET /api/v1/cases/{id}/closure`，操作名 `getCaregiverCaseClosure`。请求只接受 Bearer 会话和路径上的 Case ID。成功响应严格为 `{ caseId, closureReason: "USER_WITHDREW", closedAt }`，响应使用 `Cache-Control: private, no-store`。失效认证返回 `401 UNAUTHENTICATED`。案不存在、无权、ID 无效、无符合条件的本人事件、案尚未关闭或来源理由不符时，均用 `404 CASE_NOT_FOUND` 遮蔽。查询失败或违反来源唯一性等持久化约束时返回脱敏服务器错误。该读取只使用已有授权的 Case 事件 SELECT、身份和个案读取能力。

## Acceptance Scenarios

1. **AS-WH-01　新会话读回原事实**　合成成人家长通过正常 TCP HTTP 主案入口明确退出，随后登出并以同一身份重新登录。从列表找到原 Case，使用新会话和 Case ID 读取成功。理由和 UTC 毫秒时间分别等于原 POST 回执及实际数据库事件、Closure。以隔离夹具让 Case `updatedAt` 晚于关案时间，读取仍等于原事件时间。独立结果为 `UNKNOWN` 时，响应只包含已验证的退出信息。读取全程使用正常 runtime role，由当前 Bearer 会话和 Case ID 完成。**Upstream** FR-WH-01–03、U16、V1-C11/C13/C23。
2. **AS-WH-02　重登、失权及来源边界**　覆盖别家家长、普通成员、孩子或工作人员身份、失效或过期会话、无当前管理资格及成人资料不可用。单独在隔离夹具中使用有当前 Case 读取资格但与原事件 Account 不同的主体，核对本人边界。覆盖 OPEN、WAITING、LOST_CONTACT、暂停、旧 CLOSED 无 083 事件，以及其他理由或错误版本的取数边界。缺少其他理由的获准 V1 写入口时，用隔离的取数边界校验该否例。验证跨案、不同来源和无权结果一致遮蔽，真实查询故障为脱敏错误。在受控的数据库等待中让会话过期或失权先发生，响应不得释放退出事实。**Upstream** FR-WH-01–03、U16、V1-C03/C20/C21/C27。
3. **AS-WH-03　复发后的历史及原合同**　用已发布的合法复发命令从已结案 A 创建 B，随后分别读 A 和 B。A 仍返回原事实，B 未完成本人关案时无此记录。逐值比对原三项 Case GET、原 `POST closeCase` 合同、旧案和新案的业务行、事件、审计、命令槽和调度，证明读的过程中没有业务写入、动作资格或旧工作产生。**Upstream** FR-WH-02–03、U16/U20、V1-C13/C14/C23。

## Acceptance Evidence

| 验收项 | 所需证据 |
| --- | --- |
| AS-WH-01、02 | 隔离 PostgreSQL 18 与真实 TCP HTTP。核对非 owner 的 `xiaoshuyin_app` 的既有 RLS 权限、已提交 083/086 事件和新会话，记录响应、故障与边界。授权与时效用实际等待顺序验证。 |
| AS-WH-03 | 真实 085 复发路径、实际行前后对照、精确 OpenAPI 和生成类型差异。对关案和既有 Case 读取做针对性回归，按仓库规则登记新验证用例。 |

使用 002 已授予 `xiaoshuyin_app` 的 Case 事件读取能力及现有按 Family 的 RLS。私有 Closure 表留在原数据库权限域。 [002 数据库定义](../../db/migrations/002_case_core.sql) · [083 数据库定义](../../db/migrations/083_case_caregiver_closure.sql) · [既有真库证据](../../tests/evidence/case-caregiver-closure.json) · [086 旧数据升级证据](../../tests/evidence/case-caregiver-closure-session-expiry.json)

该阶段冻结用户语义与验收终点。Plan、Checklist、Tasks、独立 Audit 1、Planning Freeze 和 Owner 开发准入依原流程接续。
