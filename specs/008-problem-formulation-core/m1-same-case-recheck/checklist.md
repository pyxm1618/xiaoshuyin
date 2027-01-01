# 008 有限规划与受保护执行 Checklist
- [ ] C01-P1：四 Spec Blob、三基线的现 owner/path 精确确认；不新增注册、迁移、API 或改 Authority。
- [ ] C01-P2：原内部 resolve 的 hash/slot/savepoint/读写权限和旧公开接口不变，新内部意图的 hash 独立且不依赖 mutable candidate。
- [ ] C01-P3：候选无关幂等预锁 → Family → Case → formulation，同事务 supplier；不存在嵌套连接、反向锁或过期快照变更。
- [ ] C01-P4：真实 01003 后继 lineage、有权旧来源与当前新材料、其它依赖/未知/冲突及源权限分别验证；不从输入/缓存伪造依据。
- [ ] C01-P5：合法事件有唯一旧版 SUPERSEDED、新版 PRESENTED/CURRENT、真实相位/版升及审计；只记真实动作，不冒充确认/家长文本；历史保全。
- [ ] C01-P6：撤权、风险、低龄用途不足、其他案/人、旧版、新键旧版、异参同键、真实并发、确定失败和丢响应、重复 GET 的零非法效果分别核验。
- [ ] C01-P7：原新理解确认、纠正、争议、未确认/退出路径不混；A2010/目标不能以旧理解推进。端到端仅按另外的 012 组取证。
- [ ] C01-P8：锁定工具/普通 PG 角色定向测试、原受保护 regression、代码门、精确提交证据、Audit2/正式CI/合后记录均为独立待证。

- [ ] C01-R4：仅已授权 problem-formulation-domain 给最小来源分类，不把首次 PRESENT 当重复重核选项；会话身份仅在当前账号既有 SELF_IDENTITY 读，切回当前家庭普通权限后才用家庭数据；缺失、过期、歧义、旧读与人工历史不可假通过。
