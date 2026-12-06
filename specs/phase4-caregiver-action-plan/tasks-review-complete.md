# 原 T007 完整复盘｜实施子任务与验收

编号只细分原 T007。所有实现项保持待交付。继承原 T007 四套验证，增加下列与真实用户行为直接相关的验证。

1. **T007/RC1 核对入口和先决条件** [REQ:TC-R01–06;FR-004–FR-007;V1-D29] 以 #320/#360 的实际已合候选复核唯一 writer、保护接口和 075、共享入口与当前 Main。按工程合同复核 Domain Policy/授权、本人节点确认和 033/035/039/040 精确依赖入口，完成最小 076 路径准入和 Owner 开发授权。 [VERIFY:保护 Main Registry 最长命中，冻结 tuples 与路径一致，真实角色 PostgreSQL/TCP 对缺 Complete 及不支持动作的 RED；实际批准和接口身份可读取]
2. **T007/RC2 同一命令完成三动作** [REQ:TC-R01–05;FR-004–FR-006;V1T-§§6.7–6.8,7.3,24–25] 签名与一次性 proof、同 Case SQL owner、完成历史、三动作的 Plan/affected/schedule 和 receipt 事务同 PR；新增 action 使用实际已确认输入。 [VERIFY:TC-AS01–04；app-role PostgreSQL 和真实 TCP，从普通激活到三条可观察后续；检查原 Plan hash、旧确认和 Task 历史，实际节点与合法后继，准确 NEEDS_REVIEW 集和无关负例，REASSESS 后沿既有 Formulation 进入 GOALS 并保留已有 Goal Save 防线]
3. **T007/RC3 HTTP 与真实交互证据** [REQ:TC-R01–06;FR-004–FR-007;U13;U15] 扩展现有 strict POST 与精确版本读回，联验 Owner 认可的真实测试入口、原 CHECKIN 和独立 A5001/A5002；继任的已有 T006 继续使用 #320 已保护的 writer。 [VERIFY:TC-AS05–06；生成合同、严格 OPEN 兼容、当前权限下每个版本的原历史和回执。Case G/H/I/J、跨 scope、重登、旧字段不成为依据。若前端没有入口，后端实测和真实平台验收分别留证]
4. **T007/RC4 数据库与合并验收** [REQ:TC-R06;FR-006;V1-C27/C28;V1T-§§7.3,9,25,29.2] 真实两序并发、有效期、锁后重读及 rollback，准确候选收敛后审计。 [VERIFY:TC-AS05–06；clean/pre-076 upgrade/NOOP，历史多 scope/ACL/FORCE RLS，Owner 变化和 Case/Review/Plan/下游/schedule/job/audit/receipt 各点 rollback；原 tasks.md T007 核验命令全部保留；完整 verify-all、六项正式 CI、独立 Audit 2、Owner merge 与 Main 后验收]
5. **T007/RC5 业务验收和关闭决定** [REQ:TC-R01–06;SC-002/003;U13/U15] 提供可读准确版本、真实活动/历次证据和用户明确达成的下一步，逐项对照原 09 与 GOAL-R。 [VERIFY:有实际有效专业发布及资格/处理范围，适用 Legal/Consent/Compliance 证据与真实平台闭环；技术、登记、生产结果分别记录；worker/通知沿原 owner]
