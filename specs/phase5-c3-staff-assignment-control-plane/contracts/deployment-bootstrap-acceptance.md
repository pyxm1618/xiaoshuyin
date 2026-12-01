# 首个 SERVICE_CONTROL 的部署验收

V1 技术 §28.10 把初始 root operator 的授权交给可审计的部署控制面。C3 的控制面从已经生效的 SERVICE_CONTROL 开始工作。Stage A 是本地开发与 CI；进入 Stage B 邀请制试点、实际启用工作人员管理时，由该环境的部署责任方提供首授证据。[技术设计 §4 / §28.10](../../../Docs/V1技术设计.md) · [产品 V1-C34](../../../Docs/V1产品需求.md) · [C3-01 / C3-06](../spec.md)

## 对照部署记录

1. 部署责任方从该环境实际使用的变更或审计系统取得授权出处和执行回执。核对环境、执行主体、时间、授权对象的 Account / Person、GLOBAL SERVICE_CONTROL、适用的有效时间和最终 assignment ID。用原始作业记录及其前态说明这次是初始授权；已执行过的作业应回读既有记录。
2. 由该目标人员使用现有受控会话在同一环境请求 `GET /api/v1/staff/me`。记录环境、回读时间、HTTP 状态码及可追溯的执行记录。将响应正文暂存为仅操作者可读的文件。脱敏回执中可使用内部记录引用，保留与原始对象唯一对应的方式。不要存储 Bearer、Cookie、数据库连接字符串或人员联系方式。
3. 将下方示例的三个标识从独立部署回执取出。先核实 HTTP 200。此接口仅返回当前有效的本人分配。使用 jq 的环境可运行以下只读核对，输出一个布尔值。其他有独立授权的分配应按各自出处核对。[接口合同](staff-authority-api.openapi.yaml)

```sh
jq -e --arg a "${EXPECTED_ACCOUNT_ID:?}" --arg p "${EXPECTED_PERSON_ID:?}" \
  --arg g "${EXPECTED_ASSIGNMENT_ID:?}" '
  .staffPrincipal == {accountId: $a, personId: $p}
  and ([.assignments[] | select(.id == $g)] == [{
    id: $g, capability: "SERVICE_CONTROL", scope: "GLOBAL",
    familyId: null, caseId: null, parentGrantId: null
  }])
' "${STAFF_ME_RESPONSE_FILE:?}"
```

4. 只有控制面审计出处与同环境有效回读均对应，才可登记该环境的首授验收完成。保留原作业回执和独立回读引用；仅得到 200、空权限、其他身份或其他 assignment 时保持待核。真实部署首授的保管主体和授权对象由部署责任方确认，普通家庭 API 不提供创建首个控制身份的入口。

## Stage A 可重复验证

在隔离的仓库测试库运行下列既有套件。路由用例显式预置测试 operator，数据库与业务测试随后验证现有权限的授予、撤销、审计、事务失败、并发和失效状态。记录运行的仓库提交、数据库环境和结果。在新的测试库也可记录尚无 SERVICE_CONTROL 的初始状态。此类结果属于 Stage A，不产生实际部署回执。

```sh
bun run vitest run tests/db/staff-authority-foundation.test.ts \
  tests/integration/staff-authority-control-plane.test.ts \
  tests/integration/staff-authority-routes.test.ts
```
