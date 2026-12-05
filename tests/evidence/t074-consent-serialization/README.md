# T074 / FR-021 — 验收证据索引

范围：001 / Phase 1，V1-C22、V1-C28，《V1技术设计》§9、§29.5–29.6。继承 #267 正式 T074-only Audit 1；建档有限补充 Audit 1 覆盖 Head `138378b39ac7969216d6fc4d1f5bf24179b8c060` / 合同 Blob `cde7fb5989aa42db1f2cce856b573640533deb9f`，独立结论 PASS、BLOCKER/MAJOR/MINOR 均 0。正式阶段记录及最终候选 CI/Audit 2 记录在交付 PR，不通过额外行政提交循环刷新 Head。

## 证据与解释

| 文件 / 测试 | 证明的范围 |
| --- | --- |
| `baseline-targeted.log` | 原 Main `7523457599cdbb32123475e9e9f4eba09b58ad95` 的 13 文件 / 188 测试定向回归；包含参与回复隔离、退出重放、Consent、Evidence 与更正传播。 |
| `stage1-red.log`、`stage1-postgres.log` | 原始生产 Blob + 初始测试 Blob 的 8 个真实等待环与 40P01；服务器明确记录 Family FK 的 KEY SHARE，不是静态 profile 假设。 |
| `revoke-only-goal-green.log` | 撤回侧原型通过原八组；不是完整交付。 |
| `revoke-only-binding-red.log`、`baseline-binding-green.log` | 仅撤回侧原型新增首次建档死锁；相同 binding 调度夹具在原生产基线通过。该反证促成 Owner 批准有限 members.ts 补充。 |
| `environment.json` | 独立 PG18.6 / pgvector 0.8.7 / NOBYPASSRLS runtime 与强制 RLS。原 Docker VM 类型检查曾 OOM；冻结 Node26.13/Bun1.4.4 原生运行器成功接入同一 PG。 |
| `stage2-acceptance.log` | 两条路径修正后的 13 项实库验收。记录当时 Git Head 与实际工作树 Blob，诚实区分提交身份与未提交候选；最终精确 Head 的 canonical/CI 另由 PR 记录。 |
| `major01-verification.md` | 原独立 Audit 2 实证确认冲突标注反向边后，Owner 准入和独立补充 Audit 1、单一 003 函数修补、同一测试 Blob 的真实 RED → GREEN、完整 18 项（原 13 + 新 5）及仅直接相关回归的原始身份 / SHA 索引；最终 CI / 定向 Audit 2 仍由 PR 精确登记。 |

`stage2-acceptance.log` 仅规范化本机目录和 hostname，不改断言、SQL、blocker、状态码或结果；文件头保留原始输出 SHA-256，原始日志在本次隔离验证目录。

## 13 项新验收映射

- 8 项 `serializes ...`：Goal-only / Formulation Consent 依赖 × bound / unbound × 两种胜者；观察 app-role 等待、无 cycle；精确 review state、历史 lifecycle、bound pointer、撤回回执重放及后续新 Goal 拒绝。
- `does not deadlock against lawful first binding ...`：首次建档先完成，撤回等待同一 Family，提交后读取真实 bound Person 并推进指针。
- `rejects first binding after revoke wins ...`：撤回先完成，旧 grant 建档 403；Person、membership、profile、member audit 与 receipt 均无新增。
- `rolls back propagation ...`：在 Formulation、Goal 和 profile 已更新后的传播 audit 点注入失败；诊断 sequence 只证明到达故障点，不作业务 authority；全量快照回滚、同 key 只提交一次，同家庭另一 Consent、原始来源和另一家庭不变。
- 2 项 `preserves lawful re-consent REQUEST / GRANT ...`：实际 v1→v2→v3 request/grant；真实 profile 等待期间，撤回已 REVOKED predecessor 正确拒绝，不引入反向锁。

业务记录来自已认证 API 或现有授权 Common Core service。v1 Consent 只作依赖；可选 UNDER_14 Person 仅在合法 consent-first 建档，不进入该 Case 的 Evidence、target 或 Participant。临时调度/故障对象均在 finally 精确清理，不修改迁移、授权或业务结果。

MAJOR-01 的五项有限补充详见 `specs/003-evidence-core/contracts/t074-conflict-serialization.md` 与 `major01-verification.md`。原十三项测试正文不变；新增仅成人来源的两种冲突/撤回胜者、冲突传播回滚/同 refs 幂等与隔离、原拒绝优先级和锁内当前 group；没有新 Consent gate、内部 key/receipt 或未满14岁 CASE 放行。

## 01 / 03 交付边界

现有 01 的私密回复隔离、显式用途注入拒绝、退出后重放阻断，以及 03 的真实 writer authorization、provenance、当前来源与更正传播，继承已合入成果并由回归复验。本次只补 T074 的合法 Consent/Family 锁序与原子性证据，不重复实现其他 Slice。

**未解决的外部与后续准入**：

1. 普通私密回复分别用于 SHARED_FORMULATION / SHARED_PLAN 的派生授权：Owner 产品选择已记录，但对应 Legal/Compliance 的 jurisdiction、actor/subject 权限、notice/policy/version、validity/renewal 与 withdrawal 适用记录，以及正式 Authority 收敛和实施准入仍缺。#283 拓扑不等于授权；#298 本人 Goal 责任不等于普通回复共享。
2. UNDER_14 的 CASE processing：旧 guardian v1 仍仅最小同意管理；具体处理类别、排除范围、新 notice/policy/version、有效性/续期、真实 guardian grant/re-consent 的 Legal/Compliance 批准及 Authority/实施准入仍缺。现行拒绝不放开，不用夹具代替合法正例。
3. 真实平台和生产批准不由这些技术测试证明。缺失批准分别登记为法律/合规/平台责任，不登记为专业素材缺口。

建议最终独立 Audit 2 和六项精确候选 CI通过后，仅销项 T074 技术问题；01/03 的上述新增用途和 UNDER_14 正向 processing 保留具体阻塞。Tasks 不在未合入时勾选，Task provenance registration 与技术交付、Production approval 分别记录。
