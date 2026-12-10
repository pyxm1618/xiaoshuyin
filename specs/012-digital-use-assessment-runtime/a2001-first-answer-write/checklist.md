# A2001 首答写入 W 有限 Checklist 与 Analyze

沿用 #311 原验收矩阵，W 验证覆盖原 1–5 的真实提交、归属与有效性入口，6–10 的 W 侧撤回、过期、重入和零正文泄露，以及 11 的兼容与无发布。R 的许可、正文读取、独立交付复核和第二答留在相应原工作线。

| 检查 | 计划可核实的证据 |
| --- | --- |
| W-01 合法进入和重入 | 受控 app role 经真实启动/triage HTTP 进入 A2001，检查 row id/visit/revision。原已批准修正链让旧 A2001 失效并合法重开，row id 不变，visit 变；普通 GET、恢复、无新进入的状态操作及回放保持 visit。PG 前驱真实项目升级保留 legacy NULL，仍可使用旧问句且不发凭据。对 01004 确认原 CAS 语义。 |
| W-02 真消息关联 | 从 A2001 节点 GET 取原始凭据，正常 POST 定向 DIALOGUE，核对 201/Location、同一 message id、actor/caregiver、Case/version、Scene/visit/q、terminal run。读取仅通过既有 run status；proof 只记录引用等值/计数。 |
| W-03 caregiver | 真实 manager 合法，真实同 Family 非经理即便为成人/guardian/获邀也不产凭据、不占槽。跨 Family 合法经理不能访问对方槽；在自身合法 Case 的正常提交互不影响。直接用已授权普通角色验证 RLS 拒绝错 Person/account 的 link，且绑定只来自当次真实消息。 |
| W-04 失效与撤销 | 改造/刷新前的旧凭据、错账户/Person、同账户不同会话、同 Family 不同 Case、跨 Family、同 row 新 visit、非活动节点、Case version/switch、缺源、package/q 版本不符、session 注销/到期、凭据到期、适用 Assessment 授权撤回/Safety Hold。对每个失败逐项核实 status/body 和五类写基线差值均为零。Fresh session 可在合法状态重新获取问句。 |
| W-05 并发 | 两个真实并发连接在同访次同 caregiver 不同 key 提交，一笔 201、一笔 409、单 link、单 message+audit、单 run、单 receipt；同 key 两个真实连接只提交一次，各返回同一 receipt。通过屏障分别检验合法重入/Case 改变与提交的串行结果；提交若先成功保留历史，改变先提交则旧凭据拒绝。 |
| W-06 原子失败 | 用仅限测试库的受控失败，在消息写后令 link INSERT 失败，以及在 link 写后令 terminal run 失败，HTTP 返回通用 500。事务外观测 message、audit、link、run、receipt 均原样；清除测试故障后同 key 可正常首提。 |
| W-07 幂等 | 同 key/body 当前授权重放，包括原凭据已过期、A2001 已退出/合法重入，返回旧 201 和 Location，计数无增长。更换内容、凭据或 mode 是原 mismatch。旧无凭据 DIALOGUE 的实际预升级 receipt 在迁移后仍可重放；当前 Case/actor/session 权限丢失沿旧授权拒绝。 |
| W-08 兼容 | RAW、INITIAL、无凭据 DIALOGUE、参与者另一路、三条明确选择以及 fallback 隐藏沿原 Canonical。仅 DIALOGUE 接受可选字段，错误 mode/字段类型 422。GET 其他 node、历史/不可用 A2001 和已占槽都略去该字段。生成 OpenAPI 只包含批准的两端与新 409，现有 API 除指定 GET 字段外不返回凭据，公共 API 不披露内部 visit。 |
| W-09 零输出与数据库权限 | 独立 PG18 安装真实项目迁移（新装和 Main 带 legacy 数据升级）。核实实际 API 连接 current_user 为 xiaoshuyin_app、rolsuper=false、rolbypassrls=false、FORCE RLS、仅关联 SELECT/INSERT；新 relation 无正文列。两端后均零新任务许可、零模型/队列调用、零重问、第二答计次和 fallback 投影；无外部模型或新增费用。 |

## 交叉检查

- Spec/Plan/Tasks 范围一致。Spec A2001 当前合法照护者和原选项/顺序不变。W 专门把真实提交绑定到问句，保留 T1223、T1224 未完成。
- 阶段完整。W-01/02/04/08 对应访次和两端，W-02/03/05/06/07/09 对应持久性与提交事务，W-08/09 对应输出及无副作用。旧模型证据保留其范围，正式候选 PG18/HTTP 本轮未执行。
- Scope 完整。身份锁、防角色提升、Case/Scene 串行、业务冲突和基础设施错误、预升级流程、客户端和 OpenAPI 变动均有正负向证据计划。
- 生产路径清单覆盖真实实现需要。一个联合 binding，两条精确新归属，共享路径各有拟定单写者。验证和规划工件按 repo governance 自身路径分类。
- 准入待核。需要协调人正式定号与交接、API 受影响冻结差量回签、独立 PR-1 精确审核及 Owner merge 实际生效、Owner 明确开发授权。当前 R 状态与本阶段开发门槛独立。
