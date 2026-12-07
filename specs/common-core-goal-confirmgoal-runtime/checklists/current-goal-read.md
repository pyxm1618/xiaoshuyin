# FE-006 当前 Goal 规划 Checklist

复核日期 2026-12-07。定位 Main `b0914791`、Spec `a103e946371b058f763a1b20eb0f2e4aaa984c27`。此清单检查需求、计划和测试可执行性。

| 项目 | 检查结果与出点 |
| --- | --- |
| CHK001–003 追溯 | PASS。GRR-001–009 按矩阵完整映射 T2015–T2019，GCR-001–018、U07/U18 及上游技术设计保持。 |
| CHK004–006 范围 | PASS。GET 为新只读视图，POST SAVE/CONFIRM、幂等、If-Match 与唯一 phase writer 保持。（仅 059 原模式暂态 ACL guard 有技术 DML。） |
| CHK007–009 业务真实 | PASS。PRESENT/ABSENT/MASKED、公私 F 绑定与三类动作状态分别验证。SAVE 不验证未来输入、无 A2010 通用门槛；CONFIRM 精确持久版本且复用当前 A2010 READY。 |
| CHK010–012 架构与权限 | PASS（设计核对）。共同结果释放配对实际 owner 链；ACL 显示 059 私有，设计原签名根分域、exact identities、无任意 ref/正文、时点与 guard 清理。SQL 函数内重新验证，不信任 GUC 作为唯一身份；新 bridge 需 059/Evidence 原域确认权限及并发合同。 |
| CHK013–015 验收 | PASS（计划可执行）。两个新测试文件要求实际 DB/HTTP RED/GREEN、双方失效胜者、接口生成、六项正式 CI 和独立 Audit 2。真实 protected 正例由原 059 两 actor 合同提供夹具，仍须运行新桥。 |
| CHK016 上游输入 | DEFERRED。Authentication/Consent/Evidence、008 与 059 的新共同释放及 bridge 边界定向确认。077 准入、Owner merge 生效及开发授权各自独立。 |
| CHK017 归属/可执行性 | Mode B。正向 protected proof 不能用现有 private/grant、RLS 读、普通 caregiver 或 mutation 替代。有具体 forward-only 路径，可按 #330 接续。 |
