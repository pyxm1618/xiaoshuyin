# T074 MAJOR-01 — 实际 RED / GREEN 与有限修复证据

本索引记录已经执行的本地实物，不是新候选的正式 Actions / 最终 Audit 2 / 合并或生产批准。完整原始 log、receipt 和 Vitest JSON 保留在本次隔离验证目录 `xiaoshuyin-01-03-t074-evidence-20261204/`；下表绑定其 SHA-256，不改写原输出。

## 准入与生产范围

- [原 Audit 2 已定向确认合法内部路径上的真实缺陷](https://github.com/pyxm1618/xiaoshuyin/pull/347#issuecomment-7400893566)，没有新增冲突 HTTP route，也不声称现网已有该 route。
- Owner 明确批准原 PR #347 的有限 003 补充；[新的独立补充 Audit 1 PASS / Planning Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/347#issuecomment-7406484131)，Planning Head `00a7db13b509b778be70b9f0e1db75a8407a3eb2`，合同 Blob `82aada031cf085df6f1dc3753f7610997d3d7728`、补充 Tasks Blob `3d66c0d3358a378bf87e3602e6a92c01e05d6410`。
- 仅新增生产修改 `packages/domain/src/evidence.ts` 的 import 与 `assignConflictGroup`。现行预定 binding Blob `8ae934ce747bf499cbb73e576fd4f22ee5ce5e46` 在生产修改之前安装，与真实三路径 delta 同提交；现有 003 exact Owner、Authority / registry / 迁移 / 其他 writer 不变。
- 原 001 两条 route 未再修改。原 13 项测试正文逐字保持，正文 SHA-256 为 `aa48fc341b18a61be2074843a41406e63066b7c4c92f35128e7f1c20f9c636c4`；fixture 新增的成人冲突来源分支默认关闭，只用于新增 5 项。

## 精确测试身份

| 阶段 | Head / Tree | 生产 Evidence Blob | 测试 Blob |
| --- | --- | --- | --- |
| test-first RED | `b7d976db344c43edaa0ec9f03c06b2bef8d8d415` / `73a026d6fc39158e1dfede58377747ca0223f33d` | 原 `e19b5168985fd7e894d0199e12ee4b89314f502d` | `23e92df41856cc68f22980af9422de1bd561ac3d` |
| 最小修补 GREEN | `b7e7fcf5a7587878c0d11adfe3fb4a8a4b9775ec` / `c7c84591cb81d869c111927e643dbe4e672ad40a` | `49ee5f330f052156895984226c4096acaeac8151` | 同一 `23e92df4…` |

两个运行起止绑定的是上述已提交候选，起始工作树均 clean；冻结 Node26.13.0 / Bun1.4.4、同一隔离 PG、实际非超级用户 / NOBYPASSRLS app role。明确是 LOCAL / MANUAL，不把 local GITHUB_RUN_ID 当正式 Actions。

业务资料由真实测试模式登录、Family / Case / 本人 Message、已批准的 `recordStatement` 和当前 `withRlsTransaction` / authorization、真实 v1 request/grant、Start / Present / Confirm / SAVE Goal 建立。新增 5 项仅处理成人本人来源，v1 Consent 只作版本依赖、没有 child CASE、私密回复新用途或 AI 来源。管理员只作观察、调度锁及精确故障注入，不造业务状态。

## 执行命令与结果

| 原始 label / 命令 | 实际结果 |
| --- | --- |
| `major01-tdd-red` — Vitest 只过滤 `MAJOR-01` 五项 | exit1；3 failed / 2 passed；原 13 因 CLI filter 未跑，不计通过。A1/A2 真实 40P01；A5 缺 Family 等待屏障断言失败；A3/A4 原行为已通过。不是 setup 失败。 |
| `major01-tdd-green` — 完整 `tests/integration/consent-revoke-serialization.test.ts` | exit0；18 passed / 0 failed / 0 skipped，新五项和原十三项均实际执行。 |
| `major01-assign-regression` — 现有 writer authorization、conflict concurrency、conflict immutability 三文件只过滤 `assignConflictGroup` | exit0；5 passed，22 个无关项因 CLI filter 未跑，不新增 skip 条件，不宣称 27 全通过。 |
| `major01-typecheck` — `bun run typecheck` | exit0 / PASS，冻结版本。 |
| `major01-static-guard` — `bun run guard:static` | exit0 / PASS，0 violations。 |
| `major01-implementation-governance` — actual Git range 对 Main `11f31cda…` | exit0 / PASS，17 files / 3 production / Authority0；精确路径绑定，不自授 ownership。 |

两次 TDD 均使用 frozen runner 的 `--reporter=default --reporter=json --outputFile.json=…`，实际 JSON 的测试身份与同一测试 Blob 对应。

### A1 / A2 真实等待对照

RED：两个业务 PID `198188 ↔ 198189` 构成真实 app-role 环，管理员 PID `198190` 不在环内。CONFLICT_FIRST 的撤回成为 40P01 / HTTP500 victim；REVOKE_FIRST 的冲突调用成为 40P01 victim。没有 retry 掩盖。

GREEN：

```text
CONFLICT_FIRST：冲突等既有 Goal 调度锁；撤回的第二等待 query 为
  SELECT id FROM families WHERE id = $1 FOR UPDATE
  cycle=[]；冲突成功、撤回200 / REVOKED v2。
REVOKE_FIRST：撤回等既有 Consent 调度锁；成人冲突的第二等待也是 Family FOR UPDATE。
  cycle=[]；撤回200、成人冲突仍按现行内部合同成功，无新增 Consent 拒绝。
```

两组都精确断言原来源所有字段保持、仅 group 关联变化；Formulation / Goal 为 NEEDS_REVIEW，原 CONFIRMED / ACTIVE 生命周期不改；同 refs 和撤回历史回放不新增业务结果。

### A3 / A4 / A5

- A3：audit 故障点的诊断 sequence 仅证明 conflict UPDATE、Formulation、Goal 已到达实际更新后才失败，不作 authority。完整 conflict / source / Case / Consent / audit / receipt snapshot 回滚；同 refs retry/replay 同 group，无新 receipt，无关 Consent / 来源 / Family 不变。
- A4：在 Family 调度锁未释放时，原未授权、数量不足、缺 ref、不同既有 group 四种拒绝全部已完成且无写入 / pending backend，保留原错误与探测顺序。
- A5：合法 app-role Family holder 在竞争者等待期间形成新 group；锁内重读后按原不可迁移规则拒绝。真实 `pg.query` spy 只记录、不替换结果，fence 前后各两次 ref read、各一次原 identity / authorization read；已存在的两个 group 保持。
- 传播失败用例的 P0001 / 预期失败是故障注入验收，不把它混称为未处理死锁，也不宣称所有测试请求都应成功。诊断对象与事务均 finally 精确清理。

## 原始文件 SHA-256

| label | 原始 log SHA-256 | Vitest JSON SHA-256 |
| --- | --- | --- |
| `major01-tdd-red` | `83290012a66e21fcfcc8db0c29ef0789cb39902e7831423355e1a24cc58abb7b` | `d25a0e3157698942c8c313814be232542ed10df5d59ac416c61ae902c984877c` |
| `major01-tdd-green` | `628d907d3a1ec15f026eed69d2f8725068c6cae7ca0072d2fd3553d064717a55` | `4769569d0595cbd93dd6be9890dd72bdd6061d359bbdf8f39fb5b99504e0824a` |
| `major01-assign-regression` | `084c1c18c6043c5c577b33cbbdadc249dd2e3504b8922079a78c7313426c1839` | `85a75061dba4fd713a2855203b1bd256c4ccf47d6fee61eddcc274ac0593347a` |
| `major01-typecheck` | `ad218c66b567e93a326f5c76eeb1ef197f37ed6995d9060d7c2f24e9598209e4` | N/A |
| `major01-static-guard` | `2ad5c40c5c29b5077e09169255cef74d062c9c6851780707c9868cf9c14ccf78` | N/A |
| `major01-implementation-governance` | `655692379db946ff0811ec675e1110dfffa8f13d55f1d23607f41aef8f9a017c` | N/A |

原独立 Audit 2 将只复核本发现及新候选 delta / 实物，保留未受影响范围；最终 Head 的六项正式 CI / canonical artifact、实际 checkout / Base / parents / Tree 和严格合并门禁另在原 PR 登记，不能用本地或历史候选替代。Tasks 未勾选 / 未注册，Owner 独立决定合并，生产批准与法律 / 平台准入不由这些技术测试代替。
