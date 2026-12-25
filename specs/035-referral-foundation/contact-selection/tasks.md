---
description: "Slice 35 bounded opt-in contact selection"
---

# Tasks: Slice 35 — 工作人员真实联系尝试核对

**Input** [规格](spec.md)、[规划](plan.md)、[验收列表](checklist.md)。沿原 035 T3524 后续唯一 T3525–T3528，Mode A。Master 仅批准窄私有工程；本组任务待最终真实组合验收，均未勾选。

- [ ] T3525 [REQ:U19] [REQ:V1-C26] 完成独占 035 GET view 与严格 same-case Staff 真实发生来源；核实际 HTTP 无缓存两项 ACCEPTED 辨识、独立证据和旧四字段不变。同一现有状态命令、授权/用途、事务、旧写合同不扩张。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/referral.test.ts tests/db/referral.test.ts tests/integration/referral-openapi.test.ts]
- [ ] T3526 [REQ:U19] [REQ:V1-C26] 完成受保护同事务真实合成证据、scope/actor/resource/version/occurrence/permission/revoke/时限反例、无源503与明确空、零业务写、原 CONTACTED 与旧幂等/版本回执，真实普通角色 PG 与 HTTP；原独立私有证据不替代组合验收。 [VERIFY:bunx vitest run --allowOnly=false tests/integration/referral.test.ts tests/db/referral.test.ts]
- [ ] T3527 [REQ:U19] [REQ:V1-C26] 由唯一共享组合写者更新同源 optional CONTACT_SELECTION selector 与精确 strict two-member anyOf、JSON/TS 和有限冻结 checker；先核具体新增合同，再还原旧 GET 比对，完整保留原 035 YAML 和全部旧语义；验证错误 selector、新/旧成员、额外状态等反例不得通过。 [VERIFY:bun run openapi:generate + bun run openapi:check + bunx vitest run --allowOnly=false tests/integration/referral-openapi.test.ts tests/integration/openapi-semantic-equivalence.test.ts + scripts/openapi-check.mjs]
- [ ] T3528 [REQ:U19] [REQ:V1-C26] 以实际 integration 到最终合成候选的净 diff 生成 035-contact-selection binding 与实际 G1 inventory，独立审核准确源码、冻结原件、生成差量与本次可信执行；正式 Spec/CI 及独立 Audit 2 绑定 exact base/head/实际 merge tree，申请唯一合并窗口后实际核合后 CI。 [VERIFY:node scripts/update-g1-case-inventory.mjs + node .specify/scripts/validate-governance.mjs + node .specify/scripts/validate-change-governance.mjs + bun run typecheck + bun run guard:static + bun run openapi:check + bun run verify-all + tests/integration/referral.test.ts]

## Execution order and evidence

T3525/T3526 的既有私有真实证据绑定 `19482f8c384a16629d2cba09920cff381307f813` / `595c43868d64e2f699496711a73175cc03934c22`：开发与全新独立审核各 37/37（隔离合成真库范围）。后续 T3527→T3528 需实际共享合成和最终候选的证据，不能把原独占测试当成正式 CI。无真实获准来源时正式 opt-in 保持 503；专业资格和实际运营仍需原 T3518/T3519 各自证据。无新的真实运营、专业批准或用户数据调用。
