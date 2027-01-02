# Requirements-quality checklist（Planning AI2；本页勾选是规划审查，不是实测 PASS）
- [x] 唯一已复现缺陷/用户价值、A4010/A4012、Phase 2和归属均可定位；没有另起 DB/FE 工作或产品决策。
- [x] 七项和依赖全量、既有输入 trim 边界、对象键序/数组序、非材料字段排除、少量真差异及依赖-only 分开。
- [x] 认证、可见性/归属、锁/版本、Safety/源依赖、幂等 REPLAY/MISMATCH vs 新操作顺序均有合约与验收。
- [x] 对 PENDING_CONFIRMATION 特别保已存在单方签名；不可变版本不误归 422；no-op 不解复核；ACTIVE 无差异合法复核另有独立 POST。
- [x] 422 为公开业务拒绝，不是格式错误、500 或成功；不全局截获 SQLSTATE，不改 CAS/trigger。
- [x] 负例、正例和浏览器/小程序不发未改请求须独立举证；PG 业务快照和真实 HTTP 不用静态断言代替。
- [x] Mode A 生产路径已有 Main 准入；不伪造 Owner 逐项签发、正式 PR 门禁、开发或独审结果。不改变冻结内容未触及成果，当局部授权/所有权失配时停在该项。
