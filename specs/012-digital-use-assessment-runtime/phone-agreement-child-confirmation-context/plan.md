# Slice 12 手机使用约定孩子本人确认 | 实施规划候选

用现有 TypeScript/Fastify、Zod 和 PostgreSQL RLS，让获准孩子从本人可确认的当前修订取得同快照的案版本。范围见[同目录 Spec](spec.md)。交付使用 FE-012/T1225 后续的 Mode A，先在同一 Draft 完成独立规划与 Owner 开发授权，再由固定 012 开发接续。

## 1. 精确合同

| 调用 | 合同 |
| --- | --- |
| `GET /api/v1/cases/{id}/digital-use/contract/current/versions` | `getCurrentPhoneUseContractVersions` 的默认 200 严格为 `{activeVersion,openRevision}`。 |
| 同一 GET 带 `include=CHILD_CONFIRMATION_CONTEXT` | 200 为 `{activeVersion,openRevision,expectedCaseVersion}`。新增值为整数 `1..2147483647` 或 `null`。数字仅见于当前可确认的孩子本人和本案当前 `openRevision`。`null` 表示该读取已获准，但当次没有可用于孩子确认的案版本。默认字段均用原 DTO。按需响应 `Cache-Control: private, no-store`。 |
| 查询参数与读取失败 | 查询 schema 只有可选的上述枚举值。无效值或重复参数用既有 `422 VALIDATION_ERROR`。不存在/已失去读取权限沿原拒绝。已失效会话沿原认证 401，数据库序列化冲突沿现有 409。 |
| `POST /api/v1/cases/{id}/digital-use/contract/{version}/confirm` | `confirmPhoneUseContractVersion` 现合同。路径 `version=openRevision.version`。同一孩子本人会话明确确认时从该响应取 `expectedCaseVersion` 及 `expectedDraftRevision=openRevision.draftRevision`。使用原 `Idempotency-Key`。成功仍为 200 与原 `PhoneUseContractDto`。 |
| 提交过期 | `409 STALE_CASE_VERSION` 或 `409 PHONE_USE_CONTRACT_STALE_REVISION` 后重读。仍有数字时，显示最新当前修订并等待孩子再明确确认。无当前资格或会话失效时按原门禁退出当前确认操作。仅同一结果未知的传输重试重复原载荷和原键。 |

生成的 200 schema 将 `expectedCaseVersion` 表达为可选且可空。默认响应省略该键，按需的成功响应必有该键，条件由运行时和合同用例固定。

## 2. 运行时与权限

1. 沿用 `getPhoneUseContractCurrentVersions` 的 `REPEATABLE READ`、Family → Case 锁序和 `PHONE_USE_CONTRACT` 非管理读取路径。在 `childCanReadContractVersion` 已核定的本案当前 `open` 上做当前确认条件检查。复用其现有 `requirePhoneUseContractChildConfirmation`、评估目标、有效参与及关联 Compliance 判断。已有约定绑定的 participation 必须仍有效。延后绑定的草案依现有规则解析同案当前 ACTIVE 本人 participation，读取阶段不写绑定。
2. 在读侧先核定 `open.review_state === 'CURRENT'` 且没有本修订的孩子确认，再复用确认前的只读判断 `assertNodeCasePreconditions`（A4010/A4012 共用 Case 生命周期）、`assertOrdinaryProgressionAllowedRaw`、`assertCurrentDigitalUseProblemFormulation` 的 `AUTHORIZED_CONTRACT_CONFIRMATION` 用途、`assertRecordedDigitalUseSolutionStage` 和 `assertConfirmableContractTerms`。已知业务阻断对该字段投影为 `null`。SQL、锁和未知故障按现有处理传播。第二次确认后的模板、依赖、双签与原子激活仍由现有 POST 的 `activateConfirmedContract` 判定。
3. 仅按需且通过上述检查时从已锁定 `caseRow.version` 组装数字。普通读保持原对象。按需管理方和可读但当前不能确认的孩子得到 `null`。数据源和 DTO 属于同一次读取，服务端按当前 POST 重新判断；前端无须从其他端点取得 Case 数据或持有额外凭据。

成功过的孩子确认在该修订保留原 `childConfirmation`，按需读得到 `null`，页面可按已授权的确认记录展示。尚在等待传输结果的原命令使用已有请求和原键重试。现行 POST 在查幂等回执前复核 Case 版本及相关门禁，原重放条件仍适用。

[双槽事务和 DTO 组装](https://github.com/pyxm1618/xiaoshuyin/blob/6df6aaa0c7cf4de73a21a51e1f2fb219841d8e48/apps/server/api/src/services/digital-use-phone-contract.ts#L611-L660) · [现有本人确认事务](https://github.com/pyxm1618/xiaoshuyin/blob/6df6aaa0c7cf4de73a21a51e1f2fb219841d8e48/apps/server/api/src/services/digital-use-phone-contract.ts#L927-L1001)

## 3. 落地范围与归属

| Main 已登记路径 | 计划触点 |
| --- | --- |
| `apps/server/api/src/routes/digital-use-phone-contract.ts` | 012。解析并传递 opt-in，设置按需响应缓存头。 |
| `apps/server/api/src/services/digital-use-phone-contract.ts` | 012。同授权快照内投影。当事人、合规与确认前判断沿现有 owner。 |
| `packages/contracts/src/digital-use-phone-use-contract-schemas.ts` | 012。复用现有整型范围，声明严格可选参数及可选可空响应字段。 |
| `apps/server/api/src/openapi-spec.ts`、`packages/generated/openapi.json`、`packages/generated/openapi.d.ts` | 012 已有共享归属。同步同一 operation 的参数及类型，从实现生成。共用产物在现有窗口依实际 Main 生成。 |

同步既有 `../contracts/digital-use-phone-contract-api.openapi.yaml` 与下列验证。实施差量用既有生产路径绑定方式记录。数据库、Owner Registry、Authority Docs 与测试环境原配置沿用，迁移数为零。规划以四份文件提交，开发与独立复核记录由各自责任人填写。
