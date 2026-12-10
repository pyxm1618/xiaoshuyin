# Requirements Quality Checklist — Slice 37

**对象** [冻结 Spec](spec.md) · [Plan](plan.md) · [公开合同](contracts/case-recurrence-api.openapi.yaml)。**日期** 2026-12-10。检查结果仅覆盖规划质量。

## Traceability and Scope

- [x] CHK001 FR-001–005 和 AS-01–04 对应 U05/U20、V1-Cxx 及现行技术 §§6.4/6.6–6.7、8、9、23、28.3、29.4、34、38。
- [x] CHK002 四份 Authority Blob 及冻结 Spec 独立核对，Plan 补齐传输、存储及验收接缝。
- [x] CHK003 可从 [Tasks](tasks.md) 追到每一 AS、SC 和相应证据。
- [x] CHK004 仅已结案历史的明确新轮次，维护中回到评估与 Closure 写入归原 owner。
- [x] CHK005 新案沿 V1 同家庭唯一主线、候选和当前权限；A/010xx 保留现行路由。
- [x] CHK006 单新操作、单一迁移和精确所有权。沿现行 Case、授权、迁移、幂等、首述与评估机制。

## Product Fidelity and Boundaries

- [x] CHK007 旧案、结案、独立 Outcome（含 UNKNOWN）及老业务逐项留存，新案使用新首述和当前许可。
- [x] CHK008 缺少真实 Closure、不可见、不可用、陈旧、异参和已提交未确认均有显式行为。
- [x] CHK009 当前有主案时保存候选。007 的独立切换及 003/008/012 原门禁负责正式主线。
- [x] CHK010 技术栈、公开错误形状、生成客户端和现有迁移顺序可复用。
- [x] CHK011 当前成人管理、既有来源范围与 Safety 由确定性业务边界判定。
- [x] CHK012 复核事务/释放权限、真实 083 最小列、限定 RLS/签名入口、作用域键、数据权利和旧读回归。

## Verification and Decision

- [x] CHK013 AS-01–04 各有独立验证与真实联验路径，覆盖真实非 owner 角色、并发和提交边界。
- [x] CHK014 对既有路由清单只追加获准操作；已冻结的行为、负例和 G1 历史用例身份可保持。
- [x] CHK015 当前公开合同与隔离验证可先执行。真实闭案来源、其他原因的真实来源和正式部署保留明确证据条件。
- [x] CHK016 现有 Authority 足以定义成人家长新轮次。036 的实际受保护事实与窄读取权限是接线前置，合格前保持真实联验 BLOCKED。
- [x] CHK017 最小首组只交公开合同、原路径回归和隔离验证。真实 036 联验集中在后继任务。
