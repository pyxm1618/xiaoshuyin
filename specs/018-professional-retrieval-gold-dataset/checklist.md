# Slice 18 · 离线结构准入审查清单

> Author 自检及 Analyze。独立 Audit 1、Planning Freeze 和 Owner 开发授权待定。以下证据限于本地规划候选。

## Requirements quality

- [x] 一个 Slice、一个 Gold 格式，历史冻结对象和 T1801–T1822 的所有门禁保留。
- [x] 范围限于离线 schema、固定提交读取、结构与合成证据。合成专用路径中的 manifest 有经内容哈希绑定的显式标记，输出状态只描述结构。
- [x] 017 资料的精确版本、来源和 Scene 包身份有规范投影，知识状态与 Gold 状态分别建模。
- [x] 五个验收场景均有真实后续验证入口，待报告结构测试结果。
- [x] 权威结果、真实数据接收和技术结构各有独立依据。
- [x] 确定一个新 product 文件的 EXACT 路径，scripts/tests 沿固定路径分类，无广泛路径或第二份权威。
- [ ] 独立 Audit 1 按确切四 Blob 核查，通过后登记 Planning Freeze。
- [ ] PR 1 中有限归属正式合入并验后，Owner 独立授权该结构段。

## Cross-artifact analysis

| 要求 | 计划 | 任务与观察方式 |
| --- | --- | --- |
| S18-O01 | Contract boundary、V01/V04 | T1823、T1825。对四种形状做正反验证，Gold 自身 lifecycle 与 review/validity 分离。 |
| S18-O02 | Contract boundary、V02/V04 | T1824、T1825。冻结提交读回，文件路径、对象、版本失败，工作区变化不改结果。 |
| S18-O03 | Contract boundary、V01/V02/V04 | T1823–T1825。确定性摘要、重复与矛盾拒绝、精确跨文件引用，权威未知维持 UNAVAILABLE。 |
| S18-O04 | Constitution Check、Contract boundary、V01/V04 | T1823、T1825。实际 017 lifecycle/review/validity 映射和正反结构。 |
| S18-O05 | Implementation and paths、V02–V04 | Read-only preflight、T1823–T1825。临时本地 Git 合成结构、限路径、无真实发布与运行。V01/V02 都须拒绝缺标及错标的重算摘要工件，先验标记再读其余文件。 |

历史四件只存在于 018 冻结分支，基线 Main 尚无本目录。本候选沿同一 feature ID 落下有界规划四件，历史任务不重新编排，不引入另一套适用范围重叠的规格。继续使用历史正向发布验收语义。具体用语修正覆盖历史 Spec §§10、11.3、C18-13 对 017 流程状态的旧示例以及 T1801 对当前 Authority 的再读，不更改生产资格条件。

### Independent review focus

1. 核查合成目录、manifest 字面量和哈希绑定，确认读者与结构校验都拒绝缺标和错标。
2. 审查历史 hash contract 和细粒度 017 状态是否留下双重解释。
3. 审查缺对象、错误身份、错误来源摘要和审批占位是否都拒绝放行。
4. 审查 PR 1 是否只含本目录四件和有限 EXACT 归属，是否把批准规划误作实现授权。
5. 审查遗留正式门禁。#58/#59 最终专项独立回执尚未定位。目标环境的批准与资格回读、`DIGITAL_USE/v1` 真实绑定和代表性均待 #268。缺项继续阻塞完整 T1801。

原始入口为 [#268 D6 材料接收](https://github.com/pyxm1618/xiaoshuyin/pull/268#issuecomment-7336920455)。Staff/部署线提供同环境任命和可审计资格。Reviewer/D6 提供逐版本审批、真实来源与有效期。017/Scene 线提供 exact PUBLISHED/CURRENT/VALID 版及实际包绑定和授权消费回读。
