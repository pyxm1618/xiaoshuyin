# Phase 4 · 找回恢复后约定的回访

**用户结果。** 家长此前明确暂停，又按原合同恢复了同一方案。再次登录时，只持有自己的 Case ID，也能知道这次约好什么时候自行回来；无需重复操作恢复。不显示提醒已开通或已发送。

范围来自 [V1 产品需求](../../Docs/V1产品需求.md) §2.9、§22.1（U17，C15–18）、[V1 技术设计](../../Docs/V1技术设计.md) §26 和[已冻结的恢复合同 FR4](spec-voluntary-plan-pause.md)。本安排与仅依据复盘 CONTINUE 的[另一读取合同](spec-current-confirmed-return.md)不同。

- FR1：沿原 `GET /api/v1/cases/{id}/followups` 增加显式 `view=CURRENT_RESUMED_RETURN`。本人在当前主案 OPEN/EXECUTION、本人确切 ACTIVE/CURRENT 方案、现行读取授权、来源及 Consent 允许披露时，读到最新且唯一仍有效的恢复排期，返回 `{view,state:"SCHEDULED",dueAt,timezone,trackingMode:"USER_INITIATED_RETURN"}`。时间为六位小数 UTC 瞬时；时区为该次已结算恢复约定中的原时区。两者不得用设备时区、旧计划日期或当前日期推算。
- FR2：仅证实已有资格读取该案、但当前无可披露的匹配恢复日程，返回 `{view,state:"UNAVAILABLE"}`。不据此宣布已取消；不回退到过时的排期。无有效会话或无权得知案件，仍用原 401/404；真正的服务错误不可当作没有安排。
- FR3：只读，无复盘入口令牌、导出身份、联系人、通知渠道或命令。历史按计划读取、两种 CONTINUE 视图、写命令和已有导出均保留原合同。到约定时间不等于已通知、已送达或已完成回访。
