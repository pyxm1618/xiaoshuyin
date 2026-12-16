# Planning Audit 1：R4 增量（#490 / T1211）

## 结论与继承
**Audit 1：PASS（仅规划范围，非实现或验收结论）**。无实质阻断；越出下述范围仍阻断。

实际基准为 Main `44a45259103010a5e19d0ecc555bbf61158bdda6`、Head `8127e28b8db92a7e237d560c9324086491e03abe`；定位为 PR #490 冻结评论 7785846010、影响评论 7787217331。唯一四份 Authority 为 `Docs/总产品需求.md`、`Docs/总体技术架构.md`、`Docs/V1产品需求.md`、`Docs/V1技术设计.md`；本次依据为 V1 产品需求第 958–999、1070 行及 V1 技术设计 §12.3 第 1957 行、§28.3，`spec.md` 所列 U04/U05/U06、V1 Phase 2、T1211、FR-007、V1-D02/D43/C21/C25/C27/C28 均为下游。012 规格、任务、`spec.md`（S1–S4/C1–C3、验收 1–5）、`plan.md` 与原五件也是下游。原五件冻结 Blob：`spec.md` `60b84fcbe265df70eb2ff8f8c3ac54bd040b91a9`、`plan.md` `4cb838bad4234869edee2842880b6f6a7740fc84`、`checklist.md` `620c48f9271d3391bcf96b4859742665f0eb5ce6`、`tasks.md` `f31c9e58aabb84408354f62181a37e8337199706`、`analysis.md` `569e8bc117035b471459302086e8de2c4e0fa1b7`；原样继承，不改上位、冻结件及归属规则，原独审通过范围继续继承。精确新文件 Blob 待负责人回读登记。

`.specify/implementation-ownership.json` 的现有规则 `digital-use-scene-runtime-repository`：`packages/domain/src/scene-runtime-repository.ts` 为 EXACT、SHARED（012/013/016），Main Blob `c84a7df5262edae664754dd99bbf40d5f083fece`；`packages/domain/src/index.ts` 已 `export * from './scene-runtime-repository.js';`。原冻结 plan §2.2 将本路径列为只读；本次只授权在该文件新增窄只读函数，不改既有写入逻辑或共享接口。plan §5.1 同步仅消除该新增读取的阻断解释，其余只读复用及阻断条件不变。

## Analyze
首轮本地未提交实现在 apps 查询 `case_events`，违反 R4-family-table-access；静态规则禁止 apps 中家庭表 SQL，下沉领域仓库合规，不得改名、拼接或绕过。既有 `getLatestDigitalUseNodeCompletionRoute` 只返 `nextNodeCode`、`nodeRevision`，缺原主体、两条原完成路由及输入输出，须新增查询。查询取当前家庭和案内 A2001/A1000 全部匹配事件，不按当前账号过滤隐藏冲突，不靠最后一行、`LIMIT 1` 或计数判唯一；原主体资格、同意、路由、可用性仍由服务核验。`a1001.devices` 是原 Schema 的合法非空设备枚举数组；按 `A1001Response.shape.devices` 严格核实，任意对象/数组不可替代。GET 在只读事务内，仅写端在原幂等事务内，两者不混为写路径。

## R4 增量任务（均未勾选、未执行）
- [ ] [REQ:S2,S3,C3,T1211] 只在 `packages/domain/src/scene-runtime-repository.ts` 新增只读窄查询，入参为当前 `tx` 及当前上下文确定的 `familyId`、`caseId`，固定 `CASE_DIGITAL_USE_NODE_COMPLETED` 与 A2001/A1000，按家庭、案、事件类型、节点过滤，返回完整事件 ID、actor、包版、修订、路由、输入输出引用、终点等核验字段；无通用读、任意节点或 SQL 入口，不排序取末行、不 `LIMIT 1`，不改既有共享读写函数。 [VERIFY:`bun run guard:static` 通过且 apps 无 `case_events` SQL；代码观测仅精确文件新增函数，按当前家庭和案返回全部匹配事件。]
- [ ] [REQ:S1,S2,S3,C3] GET 资格核验在只读事务内调用上述查询；事件引用不足时仅增加同案引用断言元数据窄读，以当前家庭、案、事件精确断言 ID 及必需取代链限定，只返最小元数据，无通用断言读取；检查全部事件及冲突后核原主体、资格、同意、路由、可用性及当前 Evidence，缺、多义、冲突或不符均关闭，GET 零写入。 [VERIFY:`bunx vitest run --allowOnly=false tests/integration/digital-use-canonical-no-model.test.ts` 观测 GET 在只读事务内且无持久变更；合法完整双链可用，反例分别 `UNAVAILABLE`；跨案及无关 ID 不读取。]
- [ ] [REQ:S2,S3,S4,C1,C2] POST 只在原幂等事务内、按原 `Family → Case` 锁序重核同样资格及精确版本；A2001 唯一匹配 `USER_WANTS_GENERAL_ADVICE → A1000`（无终点、原明选输出），A1000 唯一匹配 `RETURN_MAIN → MAIN`（输入为 A2001 输入与输出引用并集去重、输出为空）；保留唯一 008 写者、单次 `casRecompleteSceneNodeState`、默认合同、失败整体回滚、双窗口至多一次及失权重放拒绝。 [VERIFY:`bunx vitest run --allowOnly=false tests/integration/digital-use-canonical-no-model.test.ts` 观测完整双链正例经 `A2001 → A2003` 成功，各反例分别拒绝且原状态不变；单次 CAS/事件、008 单写者、回滚无 `BLOCKED`、未知结果同键重放及失权不透旧信息。]
- [ ] [REQ:S3,C3] `a1001.devices` 使用 `A1001Response.shape.devices` 严格校验，合法非空设备枚举数组按原规则处理；原库已存数组须核实为原规范形状，任意对象、任意数组、非法元素或非规范历史形状拒绝，不宽松改写历史。 [VERIFY:`bunx vitest run --allowOnly=false` 观测合法规范数组通过，任意对象、任意元素数组及放宽输入分别拒绝，已存数据无改写，A1001 旧行为不回归。]
- [ ] [REQ:S1,S2,S3,S4,C1,C2,C3,T1211] 保留唯一 008、单次 CAS、原锁序、默认 GET/POST 合同、`A4011`、普通哈希与旧路径；不跨事务、不改既有写函数，不增表/列/迁移/依赖/配置，不改 RLS、权限、其它写端或绕过静态规则。 [VERIFY:`bun run guard:static`、`bun run typecheck`、`bun run verify-all` 通过；观测 diff 仅限本增量及原计划已授权差额，旧路径无回归。]

## 验收清单（普通细化核查，待实施后执行）
- 正例：资格全部满足且 `A2001 → A1000 → RETURN_MAIN` 完整双链成立时，GET 返回 `AVAILABLE`；POST 经 `A2001 → A2003` 成功，原首述、综合 Evidence 与 `visit` 不变。
- 反例逐项分别验证：他人/换账号/冲突主体事件、事件缺失、多余或多义、包版或修订不符、路由不符、输入输出不符、旧普通重提、重登/缓存/旧回执、授权/同意/安全/合规/目标/Evidence 变化，各自拒绝或 `UNAVAILABLE` 且原状态不变。
- 查询与存取：按当前家庭和案返回全部匹配事件，不按账号过滤，不靠末行或计数；断言窄读仅限同案精确引用与必需取代链；跨案/无关 ID 不读，`supersedesId` 追溯成立且旧断言不变。
- 事务与兼容：GET 只读事务零写入；POST 原幂等事务内完成，双窗口仅一份生效，失败回滚无 `BLOCKED`，无模型/授权/任务/提醒，缺省 Scene、`A4011`、普通哈希、历史/恢复/撤回/首次答题不变。
- 范围与数据：R4 静态门禁通过，增量仅落精确领域文件的新增窄读；`a1001.devices` 合法数组及已存规范形状通过，任意对象/数组拒绝；冻结五件、上位与归属规则未改。

## 限制
PASS 仅覆盖该路径新增窄只读查询的规划边界；原独审通过范围继承，新增路径尚未验收。实施若需改其他路径、共享写逻辑或接口、表结构、RLS/权限，或无法完整取得冲突事件，即转 BLOCKED。本文件未改产品或测试、未运行验证，不称已实施；无发布、模型调用及外发。
