# U09 · 独立 A1/后续验收核对单
**R2 仅两项初次 A1 阻断返修，原已核部分继承且不冒充最终通过。[x]规划已核=只读源码；[ ]尚待全新独立 A1 或后续执行。**
- [x] 上游 U09、阶段、原三类状态可追；旧已有 ID 的原 GET、旧键重试和 ACTIVE return 三者都不能回答「手上只有 Case 的未确认草稿」。
- [x] 真正当前性=有本人可见行＋045 单根连续同 owner 外键链＋不分格式最高版本，区分“本人无可见行”与“全案从未有行”。047 全格式 BEFORE INSERT 与 Case FOR UPDATE 串行。非普通高版本不下探。无新权限/迁移。
- [x] 旧 FE 真实只读 RED 按独立交接，不把 #504/ACTIVE 绿当 DRAFT 绿。原未答/原犹疑/需调整仍 PLANNING，原理由只由旧 detail 当前授权释放。
- [ ] A1 独立回读同一 SHA 的 045/047/056/057/062/075 所有生效约束与普通角色正反，不能把拥有某个 plan 或普通 member 当有列举权；验证共享写入归属、本包四文件 blob/hash、六条既有准入。
- [ ] R2-01：默认 exact GET 原 historical/release 回退及旧路径不变；显式 ?view=CURRENT_DRAFT 严格查询/无正文、无历史降级，同事务重验原持久 validation 与现势 disclosure。未答仍核 source；已存但读不到的 feasibility 不伪未答；不靠 checkedValidation 捷径。核 075 同版反馈 upsert 不改变 Case/Plan 4 元，默认省字段与真未答不可区分；strict 200+确证无 validation 才能称未答，合法同版新/旧反馈原样返回。真 PG 反例保持同 4 元与 CaseVersion、源撤或失匹配必须 strict 失败。
- [ ] R2-02：两端点及任何 UNAVAILABLE ETag 重新授权均使用真实年龄行锁+getComplianceProfileForCaseAuthorization/hasKnownAgeAuthority（DB 时间、有可信 source、ADULT/!minor_mode）；拒未来生效/非年龄来源/失权，无引用/ETag/strict DTO。末端 session、本人/Family、Goal/source、专业发布/撤回按真实 DB 时间与保护间隔核验；无公开 ID 分支同一输出。物理回滚必须确认，真实 DB/结算故障不吞；ETag 不取过期快照。
- [ ] 首次旅程不被误封，并且 unknown 不显示「没有草稿／建议重新生成」。不得自动打开可提交的首次新建表单、调用 select 或 probe propose。两条显式行为拆开；验证两类合成用户。
- [ ] 每个锁/权限/源/状态的反例、空记录与同一真实 Case 的 HTTP 冷登正例逐一可执行；校验旧会话、Case-only 输入、原反馈字段、严格 no-store/ETag、零写。不能为了建 fixture 暂停 FK/RLS、防护/触发器或扩大应用权限。
- [ ] 生产六路径、原 YAML 的 locator + 原详情 optional view 有限增量、共享唯一出口及真实 G1/official exact-head CI、重新独审 A2 的责任明确；无人宣称真微信/生产/现实家庭通过。Mode A Planning Freeze 和开发放行需新独立 A1 的四份 exact blob。
