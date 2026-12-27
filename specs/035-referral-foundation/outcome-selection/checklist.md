# Checklist: 035 结果选择 / Audit 1 & Audit 2
以下皆为待验命题，非已执行结果。受理基线与原范围见 spec/plan。
- [ ] A1 精确核 Docs U19/V1-C26、035 FR005–011 和真实作者/授权、同案现 CONTACTED真实写历史，旧功能是两命令但无当前可辨结果清单。核原ACTOR+CASE parent与工作归属证据各自独立；未证不能读。
- [ ] 真普通 PostgreSQL NOBYPASSRLS + TCP Fastify：隔离Staff真实登录，原 建立/接受/CONTACTED 已走原合法命令；用两个同案不同referral构造真实合成HANDOFF/CONNECTED一条、源组CONTACT/FAILED一条与两条，冷读只用真实Case路径；再以返回的ref/version走原POST分别校准真实CONNECTED/UNREACHABLE，原版本+1，每个一事件/一audit/一receipt，源组顺序字节不变，同键重放无重复。普通 GET与首次选择仍原样；单独重复试验0 mutation history/receipt/audit/Referral/Case变化，GET/选择≠外呼/执行。
- [ ] 合规与最少披露：仅 GLOBAL、wrong Staff、另一现授同案Staff但非该来源分派、无CASE、仅家庭/管理、父或子撤销、禁用/旧会话、跨案/错资源版本、阶段非CONTACTED、源返回错scope/错序/错版本、不获准的历史披露/未成年人处理/日后失权；不得泄家庭或标签/refs。一个失败成员处理范围未获准，整批在扫protected evidence/展示前拒；空/错误/有权非本人数据不可相互泄漏。
- [ ] CONNECTED禁止CONTACT已接通、SEND_ONLY、仅预约、问卷及其他非HANDOFF；FAILED禁止等待/静默、发信失败、没人接听这一推断。真实 attempt/结果发生时间与精确资源、主体、permission/use精确绑定；日期未来/旧版本/未批准display/无证据/源只给部分/二选一会混淆/同秒同显示文案而不同refs/同组重复、漏成员或count合法但组不符，整体闭门，不以索引/ID改善辨识。正例不同已发布非敏感说明确能区分。
- [ ] 准确区分：已认证合法但source未配置/挂起/与证据矛盾/不知完整/选择源不可用即503无敏感字段，确定性的已准入完整空才200 []；403/404/401等遵原route和权限，不捏造状态。无HEAD候选、no-store、非GET不触发读，且同名mutation原合同保持。
- [ ] 并发撤销/源变化/过期：读前拒，读在先持真锁且另事务等待；在事务或来源阻塞期间任一期限跨界（含无项目、空清单、末条display和合同交付前）拒，迟到结果无泄漏且可重新取得池/锁；读后真实撤权/换actor/换新version再做原POST独立拒或冲突，未写。无真实数据、身份或出站。
- [ ] 真原 routes、strict合约和负例、真实生成/OpenAPI语义、单035所有权、旧YAML/首选/原POST及权限/018等无差。A2应以真实旧入口和隔离普通PG证正反，桥仅loopback+合成login，授予/seed仅父夹具；不传token或预选evidence给FE；未跑前端真实新picker不报E2E完成。不以合成结果表明实际证据源/人员到岗/得到实际服务。

### R2 / 唯一新增验收组：无 CONTACTED 也须源正面就绪
- [ ] 使用真实隔离 ordinary NOBYPASSRLS PostgreSQL / TCP，走原合法当前 Staff CASE＋parent 和同案，构造(1)零 referral/零 CONTACTED；(2)仅原真实 ACCEPTED。同一精确案及 actor，在真正案级覆盖完整、两用途选择＋独立证据源合法就绪、有效期被锁且释放成功时，源 readiness 真实调用一次、per-referral list/display/evidence 调用0、200 {caseId,items:[]}，选择无业务写；(2)不将 ACCEPTED 当结果。对照对象仍已注册但无完整准入、同案覆盖未知/不完整、两用途之一缺真实来源、错scope/畸形就绪/有效期不证、开始已失效或在返回/释放前过期、阻塞或已取消后迟到 VERIFIED：503无引用或局部数据，不误作空、不泄漏家庭材料；实际观察取消后连接/事务/相应锁可再获，不只等待 mock flag 改变。含合法读在先持同案真实覆盖/许可锁至结束与真实撤权/变化在先拒绝。无权/撤 CASE 或 GLOBAL/无会话按原404/401、不得在未授权情形先触案级来源；授权在等待/释放时失效依原拒绝，无迟到成功。旧默认及 CONTACT_SELECTION 不调用新 readiness，全部原已验语义继承，不重造原测试。
