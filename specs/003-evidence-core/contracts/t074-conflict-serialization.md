# T074 / MAJOR-01 — 冲突标注的有限序列化补充

## Scope / Spec Freeze

本补充执行既有 **001 / Phase 1 / T074 / FR-021** 的 MAJOR-01，唯一新增生产 Owner 是既有 **003-evidence-core**，不是新 Slice、第二路线图或新业务能力。上游为 `V1-C02 / V1-C21 / V1-C22 / V1-C28`、《V1技术设计》§9、§29.5–29.6，以及 003 `FR-006 / FR-010 / FR-011 / FR-017`。003 当前内部 `assignConflictGroup` 的批准用途和语义不变。

基线 Head `54377780a881b27e5550e7866742ea54997b979b`，Tree `ddcd5bfe5ed3cd7ce13064e315346eec843d6cba`。继承原 Audit 2 已核清的其余范围和六项 CI；[原审计的定向裁决](https://github.com/pyxm1618/xiaoshuyin/pull/347#issuecomment-7400893566) 确认 MAJOR-01 已实证成立，不以无 HTTP caller 排除已批准内部能力。

Owner 明确选择 **批准有限 003 补充**：只在原 PR #347 补齐本范围的 path/task、必要规划和独立补充 Audit 1；PASS 后条件开发授权才生效。不修改其他生产路径、迁移、用途或 Authority；需要额外范围时停止并重新准入。

以下现行上游与冻结投影保持原 Blob；本补充只投影既定行为，没有待裁定的新产品语义。

| 冻结输入 | Git Blob |
| --- | --- |
| `Docs/总产品需求.md` | `97c69bb8d9c7c42070f5763fe81a3ab1ae2ecf29` |
| `Docs/总体技术架构.md` | `f2e1589e3f87d1970f5ce342887fc7d3bf95dee4` |
| `Docs/V1产品需求.md` | `139cbe39153fcc5303b46a9d0f2b77e37a547030` |
| `Docs/V1技术设计.md` | `f84ed89710bf040500f520e5b6e82362c2cd5a26` |
| `001-family-identity-core/spec.md` | `58457f745631c5a35d3be07832be0b91af273817` |
| `001-family-identity-core/plan.md` | `839f70c18f654da0b8d97f2b6e17f596449c03eb` |
| `001-family-identity-core/tasks-01-03-o2.md` | `ca9511ecc8a2dd4640956068ee25a5584b8e0b9c` |
| 原 T074 有限补充合同 | `cde7fb5989aa42db1f2cce856b573640533deb9f` |
| `003-evidence-core/spec.md` | `d3c6b1855d0a89a1216fa7c55aed7d7250c4bcad` |
| `003-evidence-core/plan.md` | `5beaf27a74db172d1d35d8fef62347b3942413ad` |
| `003-evidence-core/tasks.md` | `469722dbb8d43f9502de50301bd4691e8de58411` |
| `003-evidence-core/checklists/requirements-quality.md` | `c5a56b89852315c549f930873388b450922a1abe` |
| `003-evidence-core/contracts/evidence-domain.md` | `3dd2310ce5d26ce0140a789235925889f0701849` |
| `003-evidence-core/contracts/security-idempotency.md` | `63c4fc1ed927e40dab81eb5ba9479b6bc371a389` |
| `003-evidence-core/data-model.md` | `80767dc31c3c6beff617d97f2190faf8ced32bfb` |

## 已成立的有限缺陷

真实成人登录 → Family / Case / 本人 Message → 两条当前授权的 SELF_STATEMENT → 真实 v1 Consent request/grant（仅版本依赖，未建立 child）→ 现有 Start / Present / Confirm / SAVE Goal。Formulation、Goal 依赖该成人 Evidence 和 Consent 版本。

管理员只持既有 Goal 调度锁。冲突标注持 Formulation 后等待 Goal，真实撤回持 Family / Consent 后等待该 Formulation；释放管理员锁后，两个 `xiaoshuyin_app` PID 形成真实双向环，管理员不在环内。撤回成为 victim，实际 route / PG 原始日志为 `40P01`、HTTP 500；不是理论推测或儿童 CASE 正例。

原始脚本、receipt、日志和十个生产/合同 Blob 绑定已由原 Audit 2 独立核对，见 [实证记录](https://github.com/pyxm1618/xiaoshuyin/pull/347#issuecomment-7400830429)。诊断 exit 0 不是验收 PASS；单侧 `actualDeadlockCode:false` 不能否定撤回侧的真实 40P01。

## 有限实现 Plan

仅允许修改 `packages/domain/src/evidence.ts` 的 import 和 `assignConflictGroup()`；既有 `cases.ts::lockFamilyForPrimaryDecision` 被复用但不修改。

1. 完整保留原 `assertEvidenceCaseAuthorized`、无锁 refs 读取、数量 / 同 Family / 同 Case / 当前 group 校验及原拒绝优先级；非法调用不为等待 Family fence 而延后既有拒绝。
2. 在任何 Evidence 条件 UPDATE、Formulation / Goal 锁之前取得同一目标 Family fence；Family 消失沿用 `EVIDENCE_CASE_NOT_AUTHORIZED`，不新增错误词汇。
3. 锁内重验原 authorization，并重新无锁读取 / 验证全部 refs；锁前快照不作最终权威。局部复用读取代码可以只在本函数内完成，不重构其他 writer 或 repository。
4. 用锁内当前 validation 决定既有 / 新 group，再执行原条件 UPDATE 和精确传播。保留 group 不可迁移、同值调用幂等、原内容 / 来源 / 生命周期和 review-state 语义。
5. 撤回先时，成人的冲突标注仍按现行 CASE_READ / FAMILY_MANAGEMENT 内部合同裁定；**不新增 Consent 处理门禁、幂等 key / receipt 或 conflict audit vocabulary**。

明确不改：`recordStatement` / `recordObservation` / `recordHypothesis`、`cases.ts`、repository、authorization seam、040 / 其他迁移、另外两条已修 route、其他 consumer、Authority、Ownership / Authority / task-provenance registry、原冻结 spec/plan/checklist/tasks 和原 13 项预期。

## Path / Task 绑定

`packages/domain/src/evidence.ts` 已由 Main 的 exact `evidence-core-statement-writer` rule 归属 003；不向 001 自授该路径。补充执行任务在 `specs/003-evidence-core/tasks-t074-major01.md` 的 T079–T082，父任务仍为 001/T074；不重编号或勾选历史 003/T001–T078。

规划先冻结以下实际 manifest 的有限追加，Audit 1 通过后**在生产修改之前安装，并与真实三路径 implementation delta 同提交**。仓库 gate 要求 declared paths 等于实际 Git diff，不能提前在实际 manifest 声称未变化的第三条路径，也不为凑绑定伪改生产文件。

```json
{
  "feature": "003-evidence-core",
  "specPath": "specs/003-evidence-core",
  "implementationPaths": ["packages/domain/src/evidence.ts"]
}
```

只将上述 entry 追加到现有 `.specify/change-bindings/consent-revoke-t074-serialization.json::featureBindings`；原 001 的两条 route entry、schemaVersion、changeId、classification 不变，不改 registry。

## 定向 Acceptance / Verification

在 `tests/integration/consent-revoke-serialization.test.ts` 追加本范围，原 13 项行为和期待保持：

- **M01-A1 / 冲突先**：合法冲突调用先持 Family，再等待既有 Goal 调度锁；撤回等 Family。释放后双方提交，撤回 200，新 Consent version 正确；真实 app-role 等待，cycle=[]，没有 40P01 / 500 / 隐藏 retry；来源及 group 保留。
- **M01-A2 / 撤回先**：撤回先持 Family，冲突调用等同一 Family；撤回提交后，成人冲突仍按原内部权限成功。派生 NEEDS_REVIEW、生命周期和来源不被改写；没有新 Consent 拒绝。
- **M01-A3 / 传播失败**：在实际 conflict UPDATE 和派生传播之后注入 audit 失败，证明 conflict group、Formulation、Goal、audit、Consent / receipt 全部按原事务回滚；同 refs 重试 / 重放收敛为同一 group、不新增 receipt，无关 Consent / 来源 / Family 不变。调度及诊断对象 finally 精确清理。
- **M01-A4 / 拒绝优先级**：Family 被调度锁占用时，原未授权和非法 refs 在 fence 之前拒绝；错误 / 来源探测顺序不变、无写入、无剩余 backend。
- **M01-A5 / 锁内当前 refs**：在合法等待 Family 期间，另一合法内部调用使原快照过时；取得锁后使用当前 group 状态，原不同 group 不可迁移，不能复用锁前 validation。

先 RED 后生产修改。RED 必须来自业务可达的等待 / 结果断言，不把环境 setup 失败当死锁证据。只运行新增与直接受影响的 T074 / assignConflictGroup 用例、类型与静态检查；不重复无关功能验证。最终六项 required CI 自带 canonical verify-all，须检查实际 artifact / checkout，不另开一次无关全量本地复验。

## Requirements-quality / Analyze 准入清单

本范围无未决产品 / 架构语义；以下为规划自检，**不替代独立补充 Audit 1**：

- [x] 当前已批准内部可达性有原始 app-role / PG / route 证据，非 future-facing 推测。
- [x] 上游 FR / V1 / 技术段落、已有 003 path Owner、父任务及所有验收均可追溯。
- [x] 单一函数 Family-first + 锁内 auth / refs 新鲜性；无新 Consent、权限、API、migration 或幂等事实。
- [x] 原拒绝优先级、group 不可迁移、来源和 review/lifecycle、两种胜者及失败原子性均有明确预期。
- [x] Task / path / artifact 对应关系及 actual-diff binding 时序明确，冻结 legacy artifacts 不改。
- [x] 本地定向证据、最终六项 exact-head CI、原 Audit 2 定向裁决与 Owner merge 决定分离。

新独立 Planning AI 2 仅对该补充及受影响输入做 cross-artifact Analyze / Audit 1；Planning Freeze 的精确 Head / Blobs 和结论记在原 PR。PASS 后 Owner 条件开发授权生效。修补后原 Audit 2 只复核本发现及实际修复 delta / 新证据，保留原未受影响范围；不开展新一轮全面审计，不自行合并。
