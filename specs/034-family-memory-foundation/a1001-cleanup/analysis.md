# A1001 旧派生记录清理 · 跨工件分析

基线 `91202bc0bd8fff45e9068d6598c7df53d3f4254b`。候选从规格 Head `189fb277e77190fe30f96b9791db9ac33bc06b38` 续写，Spec Blob `d5fe6f0c4ba2aa34ee4744c69a0ccc76ad515e16`。[Spec Freeze](https://github.com/pyxm1618/xiaoshuyin/pull/439#issuecomment-7641821583)

| 规格 | 分析结论与对应证据 |
| --- | --- |
| B2-C01 | 090 生产者在真实提交内核定 `CURRENT`→`INVALIDATED` 和 exact 前驱关系，`xmin` 证明只在当次有效。消费侧结合受保护 job、已提交事件、存留来源链接、当前修订和唯一旧代核验。实核 078/090 为当前唯一写入处。078 被替换历史代具有截止，090 保留同代原空窗口。实际链接已去除或证明冲突时作业保持未完成，除非已有同一 job/key 衔接到确切墓碑的清理证据。C01、C02 覆盖。[090 来源及失效](https://github.com/pyxm1618/xiaoshuyin/blob/3b0c58e7b7b6830744cc89bb34d50db56a90ce11/db/migrations/090_family_memory_a1001_queue.sql#L130-L213) · [078 历史代更新](https://github.com/pyxm1618/xiaoshuyin/blob/91202bc0bd8fff45e9068d6598c7df53d3f4254b/db/migrations/078_family_memory_foundation.sql#L649-L695) |
| B2-C02 | 已对照锁定的 pg-boss 12.40.0 实际 `fetch` 选项和 SQL。普通领取以 queue 为范围，故利用 052 既有元数据 RLS 与 090 独立分区给服务加领取前过滤，只有真实当前资格能让相应行进入 native claim。078 家长绑定的清理入口及 090 写入授权各沿原范围。C01、C02 观测选择和拒绝，C03 校验权限和迁移。[052 权限](https://github.com/pyxm1618/xiaoshuyin/blob/91202bc0bd8fff45e9068d6598c7df53d3f4254b/db/migrations/052_phase4_caregiver_followup_queue.sql#L501-L524) |
| B2-C03 | 原生 `complete` 支持消费事务 adapter 与领取对象的 `retryCount` 栅栏，短影响数按失败回滚。工作行、结果和完成同笔提交，使用无正文墓碑和单项结果行给重投提供证明。C01、C02 观察提交前后与故障，C03 汇总原始证据。 |

覆盖 3/3。待实施验证保留在任务中，规划范围内无待裁决业务语义。两条 EXACT 足以承载任务。095 暂排且仍需协调。开发授权和 090 实际合入后启动。[实施任务](tasks.md)
