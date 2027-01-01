# M1-1.3｜已确认理解后实质更正：Common Core 同案重核
**状态：Specified / Clarified，Spec Freeze 候选；非开发授权。**
规划基线 1cbd92bca6a657c62c54e7cc9ac2cb386d3fca50；依赖候选后端 #526 d83a6dce06918334ca1ad3ef7f89fe4a6790a9bf（尚待正式合入，不能当成现行合同）。只投影 M1-1.3 的有限差额，沿用 008 原 Spec、现行领域命令与既有批准边界。与 [012 同案重核](../../012-digital-use-assessment-runtime/m1-same-case-recheck/spec.md) 分属唯一责任方。

## Upstream Traceability
- U06 / V1-C02 / V1-C03 / V1-C04 / V1-C22 / V1-C32：V1产品 §2.4、§2.5、L5321–5328，V1技术 §6.7、§12.3B.6、§23、§28.3；总产品 §4、总体架构 §3.2、§3.3、§5.1。Case 唯一 phase owner，历史与当前可用性分别保存。
- 边界：既有 008 的内部 Start/Present/Reassess 及 AUTH-006 review resolution 不公开为任意裁决 API；原公开读取、确认、异议、结构化更正仍按各自语义。Scene 的内部受权接入是本轮 012 依赖，非外部任意裁决权限。
- A2010、A3000/A4001、U07 与既有 ConfirmGoal 作为端到端验收下游，不修改目标资格、Phase 4、其它 Scene 或产品 Authority。

## Scope
| ID | 必须满足的行为 |
|---|---|
| M1-PF-01 [U06,V1-C02,V1-C22] | 旧家长确认与当前可用性分离。家长在 GOALS 对 01003 的实质更正影响旧理解时，按原证据与依赖传播令受影响对象 NEEDS_REVIEW/不可执行；历史已确认事实、来源、时间及未更正答案保留。真不同仍是不同，无实质影响时不无端创建后继。旧版不得被 A2010、目标、Scene 或客户端继续当现行执行依据。 |
| M1-PF-02 [U06,V1-C04,V1-C32] | 012 在当前合法场景业务动作中获得当下同案真实证据、来源、未知/冲突、候选与全部有效依赖后，唯一 008/Common Core owner 使用内部 material-change 复核语义，保留旧版并产生关联的 PRESENTED/CURRENT 后继，中央执行 GOALS→PROBLEM_FORMULATION。不得原地覆盖、清 review 位、复用旧结论或重复首次 PRESENT。自动候选不冒充家长确认或额外的本人修正，不静默改写以前的本人补充与异议，无法安全沿用时分别说明并请核对。NO_MATERIAL_IMPACT 仅限原条件确实成立的情况，不用于本轮三条实质更正。 |
| M1-PF-03 [U06,V1-C02,V1-C03,V1-C04] | 对新候选提供原 authorized current 读取、适用字段更正、异议、暂不确认、对精确版本人主动确认。异议、暂停、拒答不等于同意或自动结束；只有合法确认才中央进入 GOALS。若真实需要回 ASSESSMENT，须通过原 ReassessFromFormulation 的合法 basis、权限与中央转换，不机械回退全部案，也不跳过 PROBLEM_FORMULATION。证据不足、真实风险、合法退出或权利不足时保持适用真实状态，不能为验收制造后继。 |
| M1-PF-04 [U06,V1-C22,V1-C32] | 绑定同一 actor/Family/Case、当前 Case 及旧理解 id/version、Scene 版本、受影响的真实来源与有效用途；旧来源的可访问性不等于其仍是真值。现有 Family/Case/formulation 锁、原幂等序、Authorization/Consent/Safety/Compliance、审计与回滚不放宽。精确版本竞态、撤权、同键重试和失效内容读回不产生第二次重核或复活；记录实际操作者、触发事实、依据、旧/新版和中央转换的真实审计，不能伪造来源或专业批准。 |
| M1-PF-05 [U06,V1-C04,V1-C22] | 既有已经停在 GOALS+NEEDS_REVIEW 的原案也可沿合法业务动作重新核对：新旧会话回读真实当前状态（GET 零业务写），不要求先重填相同答案、不造新案。旧版本确认/总结/目标动作安全拒绝并能回到同案可做的下一步。来源仅剩资料类型时不得表示已核实正文，失权不能借恢复泄露。只有新理解明确确认后才可继续现行 A2010 prerequisites；A2010 不代目标确认。 |

## Clarifications
- 现有 public corrections 针对合法可纠正的已呈现版本，不是解除 GOALS/旧 CONFIRMED+NEEDS_REVIEW 的通用能力。不得开放 reviewDecision、任意 successorContent、phase、授权或依赖裁决给客户端；Plan AI2 在既有场景业务的窄接缝内确定接口体及 owner 事务组合。
- 新候选构造、内在权限和当前来源核验不得分落无联系的事务；若业务动作分阶段，必须有实际持久化恢复状态及结算时当前版本重验，证明不能用过期候选覆盖更正；GET 不能补写/解除待复核。既有公开协议合法行为不降级。
- §28.3 原边界不变，不增加独立自由文本补充命令或专业规则。本次补充通过已有受准材料/回答入口；若现有合法事实不足则停步。若接口只能借新公开 Review/Reassess 或新专业判据才能实现，此超出本 Spec，应回到原权威负责人与本轮负责人。
- 1.4 的正式目标内容判据差额明确不纳入；正常对照使用现有合法明确目标，不得以新词表改变资格。

## Acceptance Evidence
以 [012 验收矩阵](../../012-digital-use-assessment-runtime/m1-same-case-recheck/spec.md#acceptance-evidence) 为端到端同案测试入口，另核普通角色 PG 的旧/新 formulation 行、Case phase/version、Evidence refs、来源、授权、依赖传播、幂等、事件/审计与失败零非法增量；每一合法继续案证明新版本 PRESENTED 后由本人精确确认，并最终 A2010→同版目标 SAVE/ConfirmGoal→PLANNING，退出冷重登仍是同案、同版当前目标。真实不足/异议/风险/失权不得强推。不得以更新错误码、走通直接 B、内部函数存在、历史 test PASS 或测试数量替代本轮恢复实测。证据保留基线/精确树及前后端实际请求和 DB 回读。
