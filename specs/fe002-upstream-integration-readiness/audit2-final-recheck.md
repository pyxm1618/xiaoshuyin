# 小树荫 FE002 — Final-head Audit2 limited recheck

审查日期：2026-11-29。角色：原独立 Audit2 审查员；本次仅复核 CI 发现的有限 OpenAPI inventory correction，并重新绑定最终 Head。GitHub 与共享 checkout 均只读。

## 审查身份

| 项目 | 独立核验结果 |
|---|---|
| PR | [pyxm1618/xiaoshuyin #180](https://github.com/pyxm1618/xiaoshuyin/pull/180) |
| 最终 Head | `438d2ac02770a4858d852aac7f1225f865a06f28` |
| 最终 tree | `bbee3359263d00b2156b1d0b6804c90c5dcc5ea7` |
| Base / 核验时远端 main | `ecb1069a5b73dbaebed29bfe4e4512a40ddab2bf` |
| 前一已审查 Head / 新提交 parent | `2ab8555413146b4cc3989bd37ae0fc30fde1e81b` |
| 同树的本地 correction commit | `c5d54dd86b9a3103bff787f381d6361ae4ecb7f4` |
| 本次修正 delta | 4 files；16 additions / 4 deletions |
| PR 对 base 的完整 delta | 27 files；11 production exact paths；0 Authority Docs changed |

审查员独立读取 GitHub PR metadata、运行 `git ls-remote origin refs/heads/main refs/pull/180/head`、检查 commit parent/tree；远端与本地全部一致。PR 观测时仍 Open/Draft/未合并。本次执行前后 HEAD/tree 不变，`git status --porcelain=v1` 为空。

前一完整审查报告保留不改：`/workspace/scratch/6429974a7c80/fe002-implementation-audit.md`。该报告的 131 个独立回归、生产实现与 Authority 边界审查属于旧 Head 的真实证据，不伪称为本次重新执行。通过本次精确差异核验，原生产实现审查可与下面的有限 correction review 合并绑定到最终 Head。

## 原因与本次范围

旧 Head 的完整 CI 正确阻断了合并：既有 `tests/integration/openapi.test.ts` 的静态 schema、operation、path 清单没有包含已由 FE002 冻结合同引入的两个模型和一个只读入口。实现者记录的完整结果为 411 files passed / 1 failed / 3 skipped，3510 tests passed / 3 failed / 18 skipped；这些是旧 run 的失败结果，不能表示完成。

本审查员已读取本地 RED 日志 `/workspace/scratch/6429974a7c80/fe002-openapi-inventory-red.log`：三个失败分别是 114 vs 112 schemas、56 vs 55 operations、`/api/v1/service-entry` 被旧 allowedPaths 拒绝。它们与实际四文件修正相符。完整 CI 的归档和新 run 跟踪由 root 负责；本次未重新执行旧 RED 或全仓测试。

## Strengths / 修正逐项审查

| 文件 / 位置（最终 Head） | 本次修改与结论 |
|---|---|
| `tests/integration/openapi.test.ts:56–58` | 仅向有限 FROZEN_SCHEMAS 增加 `ConsentAdministrationRecovery` 与 `ServiceEntryResponse`；模型已存在于未变化的冻结 YAML、Zod 和 generated artifact。没有新增未经规划的 schema。 |
| `tests/integration/openapi.test.ts:169` | `Object.keys(schemas).sort()` 与完整冻结清单的 `.toEqual(...)` 保留；没有改为 subset、partial match 或跳过未知 schema。 |
| `tests/integration/openapi.test.ts:181–248` | 标题 55→56；expected operations 只增加 `GET /api/v1/service-entry`。全量排序后的 `.toEqual(...)` 保留；没有接受新 method 或任意额外 operation。 |
| `tests/integration/openapi.test.ts:292–293,358–359` | allowedPaths 只增加 exact `/api/v1/service-entry`；逐路径的 `Unplanned endpoint` 拒绝仍保留，没有 prefix/glob 放宽。 |
| `specs/fe002-upstream-integration-readiness/plan.md` | Contracts 验证表增加既有 OpenAPI inventory integration test；仍要求冻结/生成等价与有限清单。 |
| `specs/fe002-upstream-integration-readiness/tasks.md` | T005 的 VERIFY 增加该实际测试命令；仍为未勾选任务，没有将未合并/CI 未完成包装为完成。 |
| `tests/evidence/fe002-verification.md` | 明确记录旧 CI 失败、本地 3 RED / 4 PASS、修正后 7 PASS，并要求 amended Head 获得新的审查与 CI；没有抹掉失败 run 或外部阻断。 |

修正没有修改其余四个既有 OpenAPI 测试的断言，包括 live request-shape、拒绝旧 flat shape、Idempotency-Key 与幂等 replay 检查。它是在已冻结功能范围内补全旧 inventory，不是把错误实现改成测试期望。

## 不变性核验

审查员运行：

```sh
git diff --exit-code \
  2ab8555413146b4cc3989bd37ae0fc30fde1e81b \
  438d2ac02770a4858d852aac7f1225f865a06f28 \
  -- apps packages Docs .specify scripts db \
  specs/001-family-identity-core/contracts/identity-family-api.openapi.yaml
```

结果 **exit 0、无差异**。生产实现、generated JSON/TypeScript、冻结合同、四份 Authority、governance registry/validators、DB、依赖及现有权限均未被本次 correction 改动。完整 `git diff --stat` 仅列前述四文件。

因此原完整审查的微信 bounded exchange、401/503 脱敏、生产 DI、exact public GET、双 UNAVAILABLE、历史 notice hash、当前监护/家庭/consent pointer/chain/evidence/notice/policy 判定、REVOKED 补充验证、no-profile-values/no-business-writes 等结论没有因这次差异失效。

## 独立验证

在最终 Head 的 clean checkout，使用已有 Node 26.13.0 / Bun 1.4.4 / 本地 PostgreSQL 18.6 fixture 环境运行：

```sh
source /workspace/scratch/6429974a7c80/fe002-runtime/env.sh
/workspace/scratch/6429974a7c80/fe002-runtime/with-db.sh \
  bunx vitest run tests/integration/openapi.test.ts --no-cache
```

**结果：1 file / 7 tests PASS，exit 0，2.65s。** 日志：`/workspace/scratch/6429974a7c80/fe002-audit2-final-openapi.log`。

| 其他执行项 | 结果 |
|---|---|
| `node .specify/scripts/validate-governance.mjs` | PASS |
| `node .specify/scripts/validate-change-governance.mjs --base ecb1069a5b73dbaebed29bfe4e4512a40ddab2bf --head 438d2ac02770a4858d852aac7f1225f865a06f28` | PASS；27 changed / 11 production / 0 Authority |
| `git diff --check base final-head` | PASS |
| 不变 production / frozen contract / generated / Authority / governance 核验 | PASS；exit 0，无差异 |
| 最终共享 checkout | clean；HEAD `438d2ac…`、tree `bbee335…` |

没有重复 131 个已通过回归、全项目测试或生成器；这些不变的生产和合同文件已由原审查验证。本次新 Head 必须仍由 required CI 完整验证，不以有限本地 GREEN 替代它。

## Issues

### Critical — Must Fix

**未发现。**

### Important — Should Fix

**无未解决项。** 旧 CI 暴露的三处 finite inventory 遗漏已在允许范围内精确补齐，审查员在最终 Head 独立观察 7/7 PASS。

### Minor — Nice to Have

**本次不提出问题。** 不扩大为全项目重审或风格改写。

## Recommendations

- root 继续跟踪最终 Head `438d2ac02770a4858d852aac7f1225f865a06f28` 的全部六项 required checks；全部成功且正常保护流程可用后再处理 Draft/merge。旧 run 的五绿或旧 Head 的审查不能替代新 Head 的 CI。
- 本报告与原审查一起留在实现 PR 之外；不为加入报告再改变被审查 Head，也不把 AI 审查转成人类 GitHub approval 门槛。

## Declined to judge

- **新 Head 的完整 CI 最终成功与 merge 时保护状态**：本次按委托只做有限代码/测试复核；由 root 独立追踪并在合并前核验，不提前宣称成功。
- **重新执行旧 RED、原 131 回归或全仓测试**：原执行证据保留，本次 production/frozen/generated 不变；执行既定有限验证即可，完整新 Head 回归交由 required CI。
- **真实微信/现有小程序/设备验证**：T007 仍 NOT VERIFIED，fetch stub、本地 contract tests 均不能替代真实平台证据。
- **服务开放、general entry authorization、Legal Authority、完整 U02 和真实家庭试点**：T008/§40 的批准与验收缺失没有因测试清单修正而改变，继续 BLOCKED/NOT VERIFIED。
- **完整 child roster、UNDER_14 MEMBER_PROFILE、14–17/非 guardian manager profile visibility、前端实现与部署验收**：维持原完整审查的范围外结论；本次无相应代码或 Authority 变更，不增加权限和完成声明。

## Assessment

**最终 Head 独立代码审查：PASS — NO CODE BLOCKERS。**

**Ready to merge? No — MERGE_PENDING_CI；无待修复代码发现。**

理由：原完整生产实现审查与本次四文件有限复核可明确绑定至 `438d2ac02770a4858d852aac7f1225f865a06f28`，精确有限清单没有被削弱，7/7 独立回归与治理通过。待 root 在该同一 Head 上观察六项 required checks 全部 success，并确认正常保护流程可用，本审查不再增加代码阻断；Head 任何变化都不能自动继承此最终绑定。
