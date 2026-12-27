# C3-TGT 有界授权选项 · A1 检查表（候选，未签发）

对照同目录 spec「C3-TGT」、plan「C3-TGT」与 tasks T012–T016；继承 C3 原件，不重新审查已通过的两条命令。审核人逐项给出 PASS/FAIL 和原件行证据，不能以本清单充当审核或运行回执。

|ID|必须能裁决的问题|核查材料 / 不通过的例子|
|---|---|---|
|CK1|需求来自 Owner 此次有界只读，与 V1-C34/C35、§28.10、C3-01/09 对齐；未把首授、运维部署、运营界面并入|原部署 bootstrap 只证首位，不是名册；无新角色、权限、资格、DDL 或人员创建。|
|CK2|精确 route（仅GET，显式关闭HEAD并实际证未进handler/source）、严模式 union、原两个 POST 及 action/label/确定时间/稳定身份皆清楚|未知 query、返回其他人账号列表、在撤回选项多返家庭/人员字段、客户端自行拼授权字段、每次刷新改变时间或授权标记均不能通过。|
|CK3|权限先于资料读取：当前有效本人 session/epoch + 精确 GLOBAL SERVICE_CONTROL、当前部署及操作者专属完整许可、目标是部署确认的既有Staff + 当前 exact 绑定/ACTIVE证据（可以没有grant），形成交集；旧 inventory 无行且 source 无证明非真空|登录、同家/职业、旧控制 grant、合法但非本 actor 源、仅已登记 account、用 /me 或 professional candidate 作名单均不够。|
|CK4|本读中 GLOBAL、CASE 真 Family/Case 与本人原 GLOBAL parent、同人同能力 exact ID、窗口与撤回连带影响均受限|CASE 许可不反推 GLOBAL；首个 CASE 也必须有独立部署范围证明。若 GLOBAL 撤回会影响未准或证据不全的 CASE，绝不能推荐它。|
|CK5|明确已知空/确定剔除与无法判断不同；全批原子、不截断、不兜底、不泄露错误细节|缺源、来源转移/过期、同名无法区分、已配置却无法证明完整、源过量，都不能返回陈旧数据或“暂无”。|
|CK6|最后放行可线性化、无缓存，无外部无期限等待；T015 能真实控制竞态、墙钟、事务边界|只检查一次 token、actor 或初始来源；把 VOLATILE 外层单句当同一快照、未锁 actor epoch、逐投影独立时钟、两目标跨一次 commit 混合；期间撤权/过期/源换版后还返回旧数据，不能通过。|
|CK7|明确选择不是写入授权；不改变原 POST 或伪造其当前没有的 source 重验|原 revoke 重放允许历史回执；来源撤除绝不是物理撤权或给原 POST 新增政策。|
|CK8|隔离实测可执行且不会修改真实部署；普通 DB 角色、独立冷登录、真实 TCP 访问、两条真实 POST、写后业务数据/审计对照|只用 mock SQL/HTTP 注入、fixture 直接当产线证明、仅截图、未完成 B1 同 token 真权限200→403（且同 token /me200、epoch未变）就冷登录 B2 不算。|
|CK9|所有权/证据诚实：C3 原域单写，所有共享/生成/G1 由唯一 composer，openapi.test.ts 两 exact 集合仅加本GET、保留历史绑定；精确最终头再 fresh A2|本次只有四件规划；禁止宣称开发完成、A1通过、CI、发布或运营验收。|
