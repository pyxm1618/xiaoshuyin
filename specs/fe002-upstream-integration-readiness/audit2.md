# 小树荫 FE002 — Independent implementation Audit2

审查日期：2026-11-29。角色：独立 Senior Code Reviewer；只读审查席位，与开发执行分离。

## 审查身份与范围

| 项目 | 独立核验结果 |
|---|---|
| PR | [pyxm1618/xiaoshuyin #180](https://github.com/pyxm1618/xiaoshuyin/pull/180) |
| PR Head | `2ab8555413146b4cc3989bd37ae0fc30fde1e81b` |
| PR Base / 当时远端 main | `ecb1069a5b73dbaebed29bfe4e4512a40ddab2bf` |
| Head tree | `6bca4fc00fb324e1d3ed706b8abc5c31e8e40864` |
| Head parent | `ecb1069a5b73dbaebed29bfe4e4512a40ddab2bf` |
| Delta | 26 files；1,765 additions / 90 deletions；11 production exact paths |
| PR 观测状态 | Open、Draft、未合并；Head 在审查前后保持一致 |

身份不是由实施者报告代替：审查员独立读取 GitHub PR metadata，并运行 `git ls-remote origin refs/heads/main refs/pull/180/head`，两者与上述 SHA 一致。源码使用不可变 `git show` / `git diff` 读取；回归执行前后本地 HEAD、tree 与该 PR Head 一致，`git status --porcelain=v1` 为空。没有把 main 快照当作实现 PR。

已读 `AGENTS.md`、四份 Authority Docs 的本次相关章节、Slice 001 Clarifications Q4，以及 `specs/fe002-upstream-integration-readiness/{spec,plan,tasks,checklist,evidence}.md`。审查唯一实现范围是 FR-001–FR-009。重点 Authority 是 V1 产品 §18、§19A.2 D4/D5、U01/U02/U03、V1-C20/C29/C38/C39/C41/C44、V1-X02/X06，以及 V1 技术 §4.1/4.3、§7.1、§9、§12.3B.8、§28.1/28.11、§40。

四份 Authority、implementation ownership registry、authority-unit registry、authority-input snapshot 均逐字节比对 base/head 相同。差异中没有迁移、依赖、前端或部署改动；本次 change-binding 仅消费已在 base 存在的十一条 exact ownership 注册。

## Strengths

1. **真实 provider 的失败边界完整且有针对性证据。** `apps/server/api/src/auth/wechat-provider.ts:49–155` 固定官方 HTTPS endpoint、服务器端 URLSearchParams、`redirect: 'error'`、单次请求、默认 5 秒贯穿 headers/body 的 deadline、16,384 字节读取上限与 fatal UTF-8 解码；错误不保留 upstream cause/body/URL。成功出口仅 `{openid}`，并要求非空 openid/session_key 与合法整数 errcode。已知拒绝码返回固定 401，其余依赖失败为固定 503。取消不等待可能悬挂的 cancel promise，迟到的 fetch 响应也被 aborted 状态拦下。已审查 timer、reader lock、stream error、oversize、redirect、cancel rejection 与正常结束路径。

2. **生产组合真实，原身份边界未被替换。** `runtime-env.ts:134–144` 默认生产选择 RealWechatProvider；`app.ts:951–955` 保留既有明确服务器 DI seam。普通 `{code}` 登录仍在 provider 成功后才进入 Account/Person 写事务；邀请 bootstrap 的独立入口与既有 anti-enumeration 映射保持不变。两份生产组合测试实际构建 production app，只 stub 外部 fetch；验证失败无 Account/Person 新增、无 session、无 code/secret/upstream detail 的 HTTP 或日志泄露，并验证同 openid 重用既有 Account/Person。

3. **公开内容没有变成产品授权。** `routes/service-entry.ts:10–18` 固定版本、产品范围/AI 声明及两个 `UNAVAILABLE`，并设置 `Cache-Control: no-store`。查询参数不影响这些事实。`plugins/auth.ts:139–143` 仅新增两个 exact GET public exception，consent history、命令及其他 method 继续走认证。`/healthz` 行为不变。

4. **通知是原文交付，不是重写授权。** `packages/compliance/src/notices.ts:48–70` 从既有 catalog 输出 body 与 acceptance/revocation statement 及各自 hash；缺项抛错，不补造文本。原 v1 正文、statement、purpose 和 effectiveAt 未变。测试固定三个历史 hash，并分别重新计算，避免把 accepted_text_hash 错当 notice body hash。

5. **恢复范围与当前 authority 明确。** `routes/consents.ts:64–130` 先从 actor-owned 历史 guardian consent 提取候选，再独立查同家庭 membership 和当前 UNDER_14 profile guardian；没有用 family manager 或历史 consent 替代当前监护事实。当前 pointer 对应记录还须属于本家庭和当前 account。CURRENT_VALID 使用未修改的 Consent gate 检查 pointer/version/purpose/evidence/chain head/subject/notice/policy/guardian。REVOKED 明确补查该 gate 提前返回后未执行的 subject、guardian、notice/version 与 policy；不把 block reason 单独当成已认证撤回事实。

6. **保留不确定和失败语义。** `routes/consents.ts:319–359` 在既有一笔 identity → family resolution → authorize → RLS transaction 内完成只读投影；原 `items` 历史保留。可证明当前监护关系但当前 consent 不可信时返回 UNAVAILABLE/null metadata；无法证明当前关系时不将该候选加入明确不完整的列表。无 family 仍为空，歧义仍 409，基础设施异常仍脱敏 500。新增输出只有 personId、nullable consentId/version、status，不读取 person_profile_values，不写 business/audit/idempotency rows。

7. **合同和证据相互一致。** Zod、冻结 YAML、generator、生成 JSON/TypeScript 都反映新增字段和 provider 401/503/500 状态。没有修改 contract/static/governance 检查器来放行实现。下游说明明确要求同步两份生成合同，并禁止把 history、空 subjects 或 CURRENT_VALID 当作完整 roster、MEMBER_PROFILE 授权或完整 U02。

## Issues

### Critical — Must Fix

**未发现可证实问题。**

### Important — Should Fix

**未发现可证实问题。** 没有发现需要先修复的 FR-001–009 偏离、当前监护/跨家庭授权扩张、错误复用历史 consent、敏感值外泄、失败被吞为空结果或契约漂移。

### Minor — Nice to Have

**本次不提出问题。** 不把风格偏好、未来 catalog/version 扩展、未批准 roster/权限设计或整站重构包装成本 PR 修复项。

## 独立执行证据

本次实际执行环境：Node `v26.13.0`、Bun `1.4.4`、PostgreSQL `18.6`。数据库使用已有本地 extracted-binary fixture 环境；不是 Docker 执行，不是实际微信平台。没有启用破坏共享 fixture 的 `E2_ROLE_BOOTSTRAP_REPAIR_TEST`。

### 相关回归

在真实 PR Head 的 clean checkout 运行：

```sh
source /workspace/scratch/6429974a7c80/fe002-runtime/env.sh
/workspace/scratch/6429974a7c80/fe002-runtime/with-db.sh bunx vitest run \
  tests/domain/wechat-provider.test.ts \
  tests/integration/runtime-env.test.ts \
  tests/integration/production-readiness-e-startup.test.ts \
  tests/integration/auth.test.ts \
  tests/integration/identity-binding-bootstrap-route.test.ts \
  tests/integration/identity-binding-error-envelope.test.ts \
  tests/domain/notices.test.ts \
  tests/integration/fe002-entry-and-recovery.test.ts \
  tests/integration/consent-read.test.ts \
  tests/integration/current-family-determinism.test.ts \
  tests/integration/consent-validity.test.ts --no-cache
```

**结果：11 files / 131 tests PASS，exit 0；14.03s。** 其中 provider 61 cases、新增 recovery/entry 16 cases。数据库故障测试产生预期的路由级 generic error log，没有原始错误内容。

日志：`/workspace/scratch/6429974a7c80/fe002-audit2-regression.log`。

### 类型、合同与治理

| 审查员执行项 | 结果 |
|---|---|
| `bun run typecheck`，root + 所有声明 typecheck 的 workspace | PASS，exit 0 |
| `bun run guard:static` | PASS，0 violations |
| `node .specify/scripts/validate-governance.mjs` | PASS |
| `node .specify/scripts/validate-change-governance.mjs --base ecb1069a5b73dbaebed29bfe4e4512a40ddab2bf --head 2ab8555413146b4cc3989bd37ae0fc30fde1e81b` | PASS；26 changed files / 11 production / 0 Authority |
| `git diff --check base head` | PASS |
| `bun run openapi:check` | PASS，frozen semantic equivalence |
| 重新生成后的 openapi.json / openapi.d.ts 与 PR Head blob 逐字节 `cmp` | 两份均完全相同 |
| 测试、审查后的共享 checkout | HEAD/tree 未变，工作树 clean |

由于 `openapi:check` 内部会重新生成文件，审查员使用 `git archive <exact-head>` 到独立临时目录 `/workspace/scratch/6429974a7c80/fe002-audit2-contract-copy`，复用已安装的相同依赖后运行；没有让 generator 写入共享 checkout。首次副本执行因未挂接 workspace-local node_modules 而出现 `Cannot find package 'zod'`；补齐依赖目录链接后完整命令 PASS。这是独立副本环境准备问题，不是候选实现缺陷。

日志另见 `/workspace/scratch/6429974a7c80/fe002-audit2-typecheck.log` 和 `/workspace/scratch/6429974a7c80/fe002-audit2-contract.log`。

### GitHub required checks 最后观测

审查员通过 exact Head 查询 workflow runs，并读取 job/step 状态：

| Check | 最后观测结果 |
|---|---|
| Static Checks | success |
| Unit Tests | success |
| DB Migration | success |
| Contract | success；生成/语义检查及 committed artifact 校验步骤成功 |
| Spec Governance | success；含保护规则与 adversarial governance self-tests |
| Integration Tests | in_progress；canonical verify-all 尚未结束 |

来源：[CI run 46227443628](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46227443628)、[Spec Governance run 46227443669](https://github.com/pyxm1618/xiaoshuyin/actions/runs/46227443669)。它们由 exact Head 查询返回；本报告不提前宣称最后一个 check 成功。未独立重跑全仓 100 files / 1015 domain+scene 回归，该数量是实现报告中的本地记录；本次独立执行量为上面的 131 tests，GitHub Unit Tests 成功另行观测。

## Recommendations

- 候选代码无本次必须修复项。待 Integration Tests 成功后，由执行者再次核对 Head/base 与全部 required checks，再通过正常保护流程处理 Draft/merge；不需要为了提交本报告而改变被审查 Head。
- 前端后续同步 `openapi.json` 与 `openapi.d.ts`，严格展示 UNAVAILABLE 和 NOT_A_FAMILY_ROSTER；后续 mutation 继续重新校验 authority。真实平台和 full-recovery 交付须继续保留当前阻断标记。
- 本审查报告放在 PR 之外，避免把审查证据再次加入其被审查 Head 造成自指；本审查不是 GitHub APPROVED review，也不产生第二个人类批准门槛。

## Declined to judge

- **真实微信/现有小程序/开发者工具/设备端登录及邀请完成性**：没有 live credentials、fresh wx.login、device evidence；T007 仍 NOT VERIFIED，外部 fetch stub 不能代替它。
- **服务开放、general entry purpose/privacy choices、法律批准和真实家庭试点**：本次只有两个不可用事实；批准 authority/artifact 缺失，T008 对应部分仍 BLOCKED，不由审查员补作产品或法律裁决。
- **完整 child roster、UNDER_14 MEMBER_PROFILE、14–17 或非 guardian manager 的 profile read visibility**：现有 v1 scope 与 Slice 001 Q4 未批准，明确在 FR 范围外；不以 family management 推导 read permission。
- **前端页面、客户端合同同步后的 UX/E2E 与部署运维验收**：前端和部署未在本 PR 变更；本报告仅验证后端合同及其明确交接，不宣称前端已经消费新字段/状态。
- **未变化的历史 consent-list 可见性、全项目 Consent/RBAC 或存量数据修复重设计**：本次保留既有 `items` 合同和 owner gate，只审查新增恢复投影是否越界；不能借本 PR 增加新的产品权限或修改原 owner 语义。
- **测试先 RED 的历史执行过程**：已读提交内的 test-first 记录，但审查员没有回退共享 checkout 重现先前开发过程；本次 fresh GREEN、差异内容与真实行为可以独立确认。
- **整个产品已可上线、完整 U02 或 Phase 6 完成**：远超 FR-001–009，本次缺少 §40 外部与整体验收证据，明确不作此结论。

## Assessment

**独立代码审查：PASS（0 Critical / 0 Important / 0 Minor）。**

**Ready to merge? No — MERGE_PENDING_CI；没有待修复的代码发现。**

理由：该 immutable candidate 符合本次严格限定的 backend integration 计划，恢复与错误路径保持 fail-closed，独立相关回归及类型/合同/治理验证通过。最后观测时六项 required checks 中 Integration Tests 尚在运行；在同一 Head 上六项全部 success、正常 merge gate 可用后，本审查不再设置额外代码阻断。若 Head 改变，当前审查结论不能直接移用到新提交。
