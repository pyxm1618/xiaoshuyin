# Implementation Plan: Slice 35 — CONTACT_SELECTION 的严格同案读增量

**Feature** [增量规格](spec.md) · Mode A · 2026-12-26 (UTC+08)

## Upstream Traceability

承接增量规格下的 U19、V1-C26 及产品 §22.2、技术 §§6.6、28.11。当前基线 integration/dot-v1 `f26a7dbeadea972b8e1554ed3e9be27be5390a1f`。原 R-01 四文档、冻结 YAML 和两份既有 035 binding 的原始字节不变。掌门批准仅私有窄工程；已审 private 源候选号 `19482f8c384a16629d2cba09920cff381307f813` / Tree `595c43868d64e2f699496711a73175cc03934c22`。此记录不是最终组合批准、正式 CI 或线上来源批准。

## Constitution Check

- [ ] 在最终准确候选复核：新视图先沿现行 `REFERRAL_STAFF_READ` / C3 授权，再由受保护同事务来源、原 processing/occurrence 核验和重复释放门禁维持用途、范围、期限、事实可信性; 不新增角色、用途或外部联系。
- [ ] 同一已有 URL；默认合同、全部已有写端、真实业务状态和原冻结文件必须原样; 无源真实 503，禁止以测试 provider 填充生产。
- [ ] 仅现有 owner 的实际净差，独立作用域生成，受保护新集成分支正式检查、独审和真实合并窗口全部单独验收。

## Design

### Existing contracts and clock

`ReferralContactSelectionSource.list/display` 是隔离注入的 server-owned source seam，必须以真实、完整的选择集合和独立许可提供有界可披露文本。其处理事务内的锁、真实源绑定、许可和截止时点是适配器合同，不可只靠返回字符串。复用 `ReferralEvidenceSource.resolveProcessingScope/resolve`、原 REFERRAL_STAFF_EVIDENCE gate、真实数据库时钟和原 Staff grant/assignment 再核。候选同实际 Case/Family/Referral/resourceId/resourceVersion/actor/assignment 匹配，证据引用及发生类型精确核对，不采用客户指定的证据源、自由文本或猜测。期限失效、证据不一致及许可无法验证拒绝全结果。真实外部来源未配置的普通 app 保持 503，测试适配器仅在隔离测试注入。当前不涉及 DB migration 或新 app 装配。

### Transport and compatibility

同 `listStaffCaseReferrals` operation、原 bearer、case id path param、no-store、已有 200/401/404/422/500/503。新增 query parameter `view` (optional，sole literal CONTACT_SELECTION；不增默认值、其它选择或身份参数)。严格分别保存旧 Staff 四字段 item 与新视图：
- `caseId/referralId`: UUID, `version`: integer 1..2147483647, `status`: const ACCEPTED。
- `serviceLabel`: trim/nonempty 1..80；`contactEvents`: minItems 1，每个事件 `occurredAt`: ISO datetime (offset allowed)，`description`: trim/nonempty 1..120，`evidenceRef`: strict `sourceId/recordId/recordVersion` 各 1..128, pattern `^[A-Za-z0-9][A-Za-z0-9._:-]*$`。省略字段外的额外键一律拒绝，控制字符在服务层拒绝。两个列表容器可合法为空。
- 仅由最终共享合成唯一写者更新 `apps/server/api/src/openapi-spec.ts:474–481` 的这一 operation query 与严格 200 **anyOf**（由于空列表同时符合两容器，不采用 oneOf）。用实际同源 `StaffReferralViewQuery`、`StaffReferralReadResponse`；其它 operation、status、security、parameters/media/schema、旧组件和全局路径集合不动；实际生成 JSON、d.ts。
- 现 `scripts/openapi-check.mjs:594–608,675–700` 的 035 strict 比较仍为门禁。后续唯一共享写者需先单独以本增量冻结条件严检 exact selector（name/in/optional/sole literal/无额外属性）、精确严格新 anyOf 成员及媒体，不允许匹配错误、第三分支、额外状态或任意放宽。**只**在上述真实差量全部验证成功后，针对该 035 GET 把新 selector 移除、原 200 成员恢复给既有严格比较；其余字段和原旧 member/全局集合仍按既有严格检查、原冻结 YAML 不改。不得普遍忽略 selector、anyOf 或跳过任一旧 035 operation。应以 wrong literal/required/member/extra key/extra status/旧默认及其它 035 mutation 漂移反例，证明变更不会削弱门禁。

## Project Structure and single writer

当前 ownership registry `81232d13a27ecef38555bdb7517200f82c345079` 已有 035 EXACT 私有 owner 4 路径：`packages/domain/src/referral.ts`、`packages/contracts/src/referral-schemas.ts`、`apps/server/api/src/services/referrals.ts`、`apps/server/api/src/routes/referrals.ts`。专属测试路径：`tests/integration/referral.test.ts`、`tests/db/referral.test.ts`（只继承/运行，不新增此文件净差）、`tests/integration/referral-openapi.test.ts`、`tests/support/referral-source.ts`。共享后续生成 3 路径：`apps/server/api/src/openapi-spec.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts`，均已有 EXACT SHARED 允许 035。仅后端长老指定的唯一组合写者进行合理合成及 Script/G1 更新。无新增登记；不修改 registry、原冻结 YAML、R-01 四文档或历史 binding。此次冻结 docs 不触碰生产源及共享路径。

最终单产品 PR Mode A，依据 `.specify/scripts/validate-change-governance.mjs:17–25,426–519`，apps/packages/db 为 product，tests/scripts/specs 为固定豁免。新 `.specify/change-bindings/035-contact-selection.json` 只能依最终真实 integration 到候选的实际净 diff 生成，沿原 feature/specPath `035-referral-foundation` / `specs/035-referral-foundation`。当前预计精确四属主+三共享 7 个 product paths；待真实生成/合成后再核。不将脚本、测试、文档或旧已存在文件虚填；不提前登记不存在的完整 product diff。

## Verification Plan

| 项 | 证据和验收 |
|---|---|
| AS1 | 实际隔离普通角色 PG18.6 与真实 HTTP 冷列表两真实合成服务，经原 POST CONTACTED、同键重放及版本冲突测试；检查另一项不变。 |
| AS2 | 错人、案、分派、source/资源/版本、非实际 ATTEMPTED、不披露、缺来源、已知空、撤权读/写、显示后期限越界真实反例、零业务写；无网络外联、无生产数据。 |
| AS3 | 旧四字段/default/旧状态和全部原 POST 不变，定向 035 route/contract、PG/RLS 回归；完成新共享契约严格生成和 checker 正反例，同源生成 JSON/TS。 |
| Formal integration | 原真实私有源 37/37 与全新独立 37/37 的已有证据明确只绑定 `19482f8c…/595c4386…`；最终真实集成分支单合成、核完整净差、实际 G1 inventory 和绑定，type/static/OpenAPI/verify-all，准确 Base/Head/测试合树及官方 CI 与独立合成审核。正式验收未完成，不因旧测试通过而假定。 |

不改变真实来源/专业准入范围；T3518/T3519 仍需真实证据及授权。

**本文件引用增量 spec 的精确 Git blob**: `7deb06d399d0ad5433b405226d59ad9385a89493`。
