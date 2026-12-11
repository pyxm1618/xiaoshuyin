# 原 T007 Review Complete｜实施与验证记录

2026-12-07。Phase 4，Mode B PR2；唯一业务交付是 CASE_OVERALL Complete 与 CONTINUE、ADJUST_PLAN、REASSESS。不新增 Slice，不改原 T007、09／GOAL-R、Authority、Ownership、冻结附件或历史迁移。

## 冻结与开工身份

合格开工 Main `d0fd3a35042237fa9f047197cf506791f4b6f553`；六项正式检查为 SUCCESS：[CI 47669111641](https://github.com/pyxm1618/xiaoshuyin/actions/runs/47669111641)、[Spec Governance 47669111599](https://github.com/pyxm1618/xiaoshuyin/actions/runs/47669111599)。#362 已合入 `1e42d1cfecec204a4688f575dfa7ff144fb6ab12`，076 的精确路径归属生效。使用唯一分支 `feat/t007-review-complete-20261207` 和独立工作树，旧分支、工作树与 AI 成果保留。继承既有 Audit 1 与 Owner 开发授权，不重做全量规划审计。

| 冻结文件（本目录相对路径） | Git Blob |
| --- | --- |
| `spec-review-complete.md` | `42b3244db31c7f79e96fca2204b9cf6cce48da2d` |
| `plan-review-complete.md` | `3e5c15ad141f63004dc6d92de272f593ac02d3de` |
| `checklist-review-complete.md` | `1b0968ff7ee8dfc3e07266dbaac1036f3255039b` |
| `tasks-review-complete.md` | `c6950eaafbb155a3dd5a6c145846c07ccdf46495` |
| `contracts/caregiver-review-complete-http.md` | `1cecf19bc4d5472437bd747a56ca90a13f3ab2b0` |
| `contracts/caregiver-review-complete-engineering.md` | `1cd1231addd5f3281a0375d835a82785f3157f37` |

## 实施边界

- **RC1／TC-R01–06：** 复用 #320／075 的真实同-client 保护协议与既有 Authorization、Consent、Safety、Compliance。没有适用的规则 Owner、发布或处理权时拒绝；测试 resolver 明确为 `TEST_ONLY`，不签发生产专业结论。
- **RC2／TC-R01–05：** 唯一新增迁移 `db/migrations/076_phase4_caregiver_review_complete.sql`。同一物理 PostgreSQL 事务绑定本人、Family、Case、原 Review/Plan/Goal/Formulation、规则、来源与期限；完成版本、Case、动作效果、schedule/job、audit 和 receipt 一起提交或回滚。签名域与 OPEN、激活、Checkin 分离，proof 只消费一次。
- **CONTINUE：** 保留同 Plan ID/version/hash/原确认和 Task；使用本次明确确认的 RFC 3339 瞬时与 IANA 时区，原子创建精确 Review/Plan 绑定的下一 schedule revision 和 pg-boss job。原取消记录保持历史，重复提交无重复效果；同 Plan 可开下一轮独立 Review。
- **ADJUST_PLAN：** 原 Plan/未完成 Task 停止执行；持久 ADJUST lineage 才允许 PAUSED 前任的精确后继。经既有 Proposal、本人新可行性回答和新确认完成后继激活。076 保留 T006 首次激活前修订 DRAFT 的旧流程，不把普通 DRAFT 前任误判为 ADJUST 后继。
- **REASSESS：** 从准确 Formulation/Goal/复合 FK 计算真实受影响执行链，按原域约束写 NEEDS_REVIEW 并逐行核实效果；保留原确认、生命周期、内容和无关对象。仅读证据、共享 Case/Scene 不成为失效事件；真实源事件仍走 040。正常 Assessment/Formulation 确认到 GOALS，原已确认 Goal Save 防线保留。
- **RC3／TC-R06：** 严格 POST 三分支与生成 OpenAPI 精确比较。v1 OPEN JSON/digest/receipt 不改；默认 GET 仍只返回 OPEN，`view=FULL_HISTORY` 返回 v1/v2。重放只核当前披露权和精确持久回执，不重执行动作。理由独立不可披露时整个 `completionBasis=null`；基础源受限时 404。A5001/A5002 独立身份与原回执保留。

## 实际 RED 与修复

1. 合法 OPEN 历史超过 1 MiB 后，Complete 原内部凭证携带全量历史而超限，真实 TCP 返回 500。现以有界签名凭证绑定完整私有输入的 SHA-256；SQL 先认证精确字节，再独立核对完整数据库快照、来源和决定。不删历史、不提高 1 MiB 凭证上限；三动作长历史、原 OPEN/Complete 重放和 FULL_HISTORY 均实测通过，另验证私有字节篡改、重绑定攻击、重复键、缺字段及超限凭证被拒。
2. 实际注入发现完成审计 INSERT 被静默吞掉仍可能成功。现即时核实写入，deferred settlement 再核同事务 exact audit、receipt、Review/Case 和 CONTINUE schedule/job。异常及零行写入均须整体回滚。
3. 原 T007 回归发现 076 把首次激活前的 DRAFT 前任误当 PAUSED ADJUST 前任。修正前任谓词后，保留原故障预期，未改错误实现对应的测试断言。
4. 六类期限验收必须观察真实 deferred settlement NOTICE，不能用提前过期代替结算证据。APPROVAL/PROTECTION 的期限从普通发布/激活前存在，fixture 窗口为 20 秒；结算实测越过期限后整体回滚，单请求仍限 20 秒。多请求攻击组总预算 60 秒。

## 本地验证（隔离工程证据）

原始 JSON 的摘要和候选文件身份见 `evidence/review-complete-local-verification-20261207.json`。这些测试发生在提交前的候选文件，不冒称 exact-head canonical CI。最终 Head、Base、merge base、实测 commit/Tree、run/attempt 和独立 Audit 2 在唯一实施 PR 记录。

| 实测范围 | 结果 |
| --- | --- |
| 完整真实 PostgreSQL/app role/TCP Complete 套件 | 54/54；0 failed、0 pending，约 609 秒 |
| 原 T007 VERIFY 与相关 16 文件回归 | 339/339；0 failed、0 pending，约 514 秒 |
| 归属、迁移范围、授权和原共同合同保护回归 | 80/80，5 文件 |
| fresh 安装、精确 pre-076 升级、NOOP、原 source owner 与 ACL/FORCE RLS | `migration-atomicity.test.ts` 9/9，包含在 339 项中 |
| 旧多 scope 数据升级 | 仅新增 076；73 行旧 ledger 保留；15 条 Review、70 条 receipt、118 条 audit 及所有旧数据摘要不变；3 次 app-role 原签名读回、6 次 TCP 默认/FULL_HISTORY 读回；NOOP 为 0 new/74 applied |
| 正常同 bootstrap 的 fresh/upgrade catalog | 73 relations、1070 columns、1362 constraints、250 indexes、159 policies、62 triggers、272 functions、3 schemas、99 enum labels、3 extensions、2 roles、74 ledger；12 类逐项精确一致 |
| typecheck／static／OpenAPI／diff | PASS；0 static violations；仅七项冻结增量 schema |
| 治理与对抗自测 | Spec Governance PASS；19/19；开工基线 Change Governance 111/111 |

独立 A5001/A5002 附加升级行明确 `TEST_ONLY_STORAGE`，不证明专业判断。fresh catalog16 因未复现原 bootstrap 的显式 public schema grants 而不作为精确 ACL 证据；catalog17 在迁移前执行 `db/init/01-roles.sh` 的既有数据库级 grants，与 upgrade15 精确比较。不改 SQL 或归一化差异来制造相等。

最新 Main `ddb1add91bf7307fdfe7c6cc1391ba148e115732` 的 CI 47771225508 attempt 1 因 G1 的 1800 秒预算耗尽失败，不能当作六项合格基线。T007 新增套件自身约十分钟，因此 `scripts/verify-all.mjs` 的全量命令预算有界调整为 3600 秒；保留单 worker、全部测试/断言、单请求/单项限制、覆盖门禁和失败传播，不改 workflow 或以子集冒充全量。正式 canonical 结果仍待实际执行。

## Audit 2 首次失败与有限整改

首次独立 Audit 2 为 **FAIL**，原报告及所有失败制品保留，不以 CI 成功覆盖实质缺陷。后续只复核受影响实现、迁移、时间合同与真实新候选证据，不重做全量 Audit 1。

- scanner-only Head `5be0d347612febd935d50869349815b4f7a0f825` 的六项正式检查现已核得 SUCCESS：CI `47793615400` / Governance `47793615202`，均 attempt 1。实际 checkout `3e65b6395ed5d58be919d107622394bf4d2e3aea` 的双亲为 Base / 此 Head，Tree `bd655dbd44180f308faa26014c8d53d8554e2c9c` 与 Head 相同。原 artifact `16049746397` ZIP/API SHA-256 均为 `5766315ec8e61a52325eb8b65ba833b2b6d76503f89272c64f87e53d3ebe223b`；canonical 40 PASS / 0 FAIL、5247 passed / 0 failed / 29 pending，tracked start/end clean、provenance PASS。这仅证明该旧 Head 的正式运行，不能抵消其微秒缺陷或转记后续候选。
- 独审 B1：合法六位小数秒在 076 的 `SS.MS` 返回及 service 的 Date 入队中丢失精度；严格 job/schedule 保护正确拒绝了该事务。新增三项真实 TCP 正例，在原实现上实际 500 且全对象回滚；完成时点、节点/job 精确相等、Case/Review/audit/receipt、旧 OPEN 与重放均保持正向断言。隔离库最初缺密钥的 fixture 失败另行保留，不充当 B1 RED。
- 整改只用既有已准入路径：076 从 INSERT `RETURNING id,due_at` 得到持久节点并返回精确 UTC `SS.US`；service 在原同-client 事务以 PostgreSQL timestamptz 严格等值核对确认值，现有 pg-boss producer 直接使用该 UTC 字符串。原 Date 调用保留；字符串只接受有限 DB UTC 格式并由 Node 26 原生 Temporal 验证日历。内部秒 60 的反例先 RED，再通过严格时分秒边界 GREEN。既有签名、proof 一次消费、job/schedule/deferred settlement 的严格等值和所有事务保护均未放宽。
- 同一 076 保留 `read_caregiver_followups(uuid,uuid)` 的原签名、Owner、ACL、所有谓词及锁。只有 Review 新节点确有 sub-millisecond 精度时返回六位小数；旧节点和毫秒精确节点仍返回原 JSON 时间格式。不改历史迁移或公共输入合同，不复制 producer；change-binding 仅选择 Main Registry 已准入的 queue 路径。
- 本地慢查询诊断记录了 `app.validate_professional_publication_use` 内部计划：`staff_assignments` 只有 3 行但 `reltuples=-1`，估计成本约 791506，触发 70 个 JIT 函数；单次约 529 ms 主要来自编译，shared reads 为 0。对三张现有专业表执行普通 ANALYZE 前后数据摘要完全不变、JIT 仍 on、observer 配置恢复为空；两类查询从各 20 次合计约 21.6 秒变为各 100 次合计约 85 ms，五批同一 release 的 100 次预览约 1.14 秒。此为本地诊断，不反推旧 CI 超时的唯一原因，也不代替完整 30 项或三动作套件验收。专业 SQL、参数/结果、规则、断言和原 30 秒 / HTTP 20 秒限制未改。
- 当前 076 SHA-256 `c80056401ab7b05141e0bc88241dd0922b5bb40fc59bec5dee0574786d55ba5f` 已在 fresh24 / 精确 pre-076 upgrade25 / NOOP 核验。升级只新增 076，73 条旧 ledger、15 条三个 scope 的 Review、70 条 receipt、118 条 audit 及全部旧摘要保留；3 次 app-role 原签名、6 次 TCP 默认/FULL_HISTORY 读回通过。12 类 catalog/ACL/Owner 精确相等。旧含 076 的库及旧 checksum 均保留，未更新其 ledger 充当新迁移证据。
- 一轮本地全套被执行 harness 的 120 秒总预算中断，未产生完整 JSON，记录为 **INTERRUPTED / NOT VERIFIED**；仅停止该轮自己的孤儿进程并保留日志及隔离库。后续用独立 fresh 库和足够的外层执行预算完整重跑，未改变任何 Vitest/HTTP 限制。最终完整回归、新 Head 六项正式检查和独立 exact-candidate Audit 2 以原实施 PR 阶段回执结算。
- 当前 c800 候选在 fresh24 一次完整回归 **23 文件、501 passed / 0 failed / 0 pending，exit 0**；原 16 文件 VERIFY、三动作 57 项、保护 80 项和时间戳 17 项均实际执行。资格快照 30 项及五批累计 100 次预览完整通过；写入/静默零行回滚、六类真实结算期限和微秒正例全部通过。832 秒，测试及三个生产差异文件 before/after SHA-256 相同。准确摘要及原始制品 digest 见 `evidence/review-complete-audit2-remediation-20261207.json`；这是提交前文件绑定证据，不代替后续新 Head canonical、正式 CI 或独立审计。

## 三种状态及 09／GOAL-R

- **TECHNICAL DELIVERY：首次 Audit 2 FAIL，正在按原 T007 有限整改；最终新候选的完整验证、独立 exact-head Audit 2、Owner 决定及合并后验证尚未建立。** 不提前称完整交付或可合并，后续准确候选结论记录在唯一实施 PR。
- **TASK PROVENANCE REGISTRATION：NOT REGISTERED。** 原冻结任务和复选框不改；按 #330 的来源图要求，不能把 Mode B 两份 PR 或 fixture 冒充 v3/v4 完成登记。
- **PRODUCTION APPROVAL：NOT APPROVED／真实条件 NOT VERIFIED。** 现有 `InterventionReviewWindowCriteria` 只有 `min_days/max_days/criteria` 自由文本（`packages/domain/src/intervention-definition-schema.ts`）；它不是可执行、已审核的 Review 决定。当前 `apps/server/api/src/app.ts` 不组合真实 `CaregiverReviewRulesResolver`，相关生产动作拒绝。实际规则版本与批准、生产保护事实/资格与发布用权、适用 Legal/Consent/Compliance、密钥托管及真实微信入口/闭环由各原责任线提供并验收。测试 lease、resolver 或工程 fixture 不替代这些记录，也不登记为专业原稿缺口。

**09 与 GOAL-R 保持 OPEN，不能用这轮后端 fixture 整项销项。** 三动作工程后续已实测；真实家庭能激活、看准确原版、完成有依据复盘并确认可执行下一步仍须实际专业/用权与平台证据。worker、外部通知与 #334/#335/#367 工作由原独立责任线继续，不在本 PR 接管或阻塞。Owner 独自决定合并，AI 未获自行合并授权。
