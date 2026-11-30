# Contract — Authorization, Person References, RLS, Idempotency & Transactions

**Feature**: `003-evidence-core`  
**阶段**: 原普通消息合同及 W2 实施补充

下列原命令章节描述普通消息的 `{content}` 兼容路径。W2 首份陈述及专用回执的附加门禁、锁序、重放和冲突使用本文件 W2 附录。

## 1. Authorization layers

### Application authorization

public Message 写入只复用 Slice 2 final 已批准的 Case management actor path。

以下均不能单独授予 Evidence 权限：
- Family membership；
- guardian relationship；
- 知道 caseId；
- 知道 personId。

Internal Evidence write 也必须携带已授权 Family/Case/Purpose context，并在 writer 执行时机械复核，而不是仅凭 context 注释：`actorAccountId` 对应 Person 必须等于 `actorPersonId`；Case 必须真实属于目标 Family；必须复用唯一 `authorize()`，固定 `CASE_READ + FAMILY_MANAGEMENT + specific Case`；任一拒绝 / 未知 purpose fail closed。本 Slice 不新增 authorization action，也不扩展 taxonomy；当前无 Participant，因此不能发明 Participant 权限。RLS 不替代该复核。

### RLS

默认 RLS 负责 Family isolation：

```text
family_id = app_family_id()
```

但 `assertions INSERT` 还有 Q5 要求的数据库最后防线：

```text
WITH CHECK (
  family_id = app_family_id()
  AND kind <> 'FACT'
)
```

因此 `xiaoshuyin_app` 即使 Family context 正确也不能直接 INSERT FACT。这个 guard 不替代 manager/Case/Purpose/Person-reference business authorization，也不实现 Fact confirmation；future Fact Confirmation Slice 必须显式修改 policy/contract 才能开放。

## 2. Person reference validation

当 subject/source person 非空：

1. Case 已在 target Family context 中合法读取；
2. application authorization 已通过；
3. Person 必须存在于 target Family 的 `family_members`；
4. guardian relationship 不能替代 membership；
5. UNDER_14 Person 必须是 Slice 1 已合法存在的 Person；Evidence Core 不创建 Person；
6. source message存在时还要验证 same Family/Case/source person；
7. `subject_person_id` 与 `source_person_id` 两个非空引用都必须通过 Slice 1 现有 compliance gate；`subjectPersonId === sourcePersonId` 时允许只检查一次，语义不变；`UNDER_14` missing/revoked/stale/invalid、`UNKNOWN`、profile missing fail closed，错误 code 沿用现有 gate。

数据库用 composite FK 防止跨 Family-only Person 被引用。

对 caller 的失败语义不得暴露：
- Person UUID 是否全局存在；
- 其属于哪个其它 Family；
- guardian/compliance 私密细节。

统一 domain reason：`EVIDENCE_PERSON_REFERENCE_INVALID`，HTTP 如未来暴露由对应正式 route映射，不透传 raw FK/RLS 错误。

## 3. Message public command

唯一 route：

```text
POST /api/v1/cases/:id/messages
```

唯一 command type：

```text
CASE_MESSAGE_CREATE
```

HTTP transport：

```http
Idempotency-Key: <8..128 chars>
```

JSON body：

```json
{
  "content": "..."
}
```

body 不包含 `idempotencyKey`；不得双轨。该 transport 与 final main 冻结合同一致。

## 4. Idempotency scope

沿用 shared key：

```text
(actor_account_id, command_type, idempotency_key)
```

不得新增 message-specific table/cache/request-id。

Canonical hash：

```text
sha256(canonicalJson({
  familyId: verifiedFamilyId,
  caseId: verifiedCaseId,
  body: { content: exactRawStoredContent }
}))
```

- actor/command 不重复进 hash；
- `Idempotency-Key` header 值不进 hash；
- familyId/caseId 只来自 server-verified context；
- content 使用实际存储字符串，不做 trim 后存储。

## 5. Replay / mismatch / concurrency

| input | outcome |
|---|---|
| same scope key + same hash | replay stored status/body |
| same scope key + different hash | 409 IDEMPOTENCY_PAYLOAD_MISMATCH |
| concurrent same scope key | shared lock serializes；only one EXECUTE |
| different key + same content | separate messages |

Replay/Mismatch 不增加 message/audit/assertion/observation。

current Family 无法唯一解析时沿用 Slice 1 Final 的 409 `CURRENT_FAMILY_AMBIGUOUS`；该 409 与 `IDEMPOTENCY_PAYLOAD_MISMATCH` 并列构成 Message route 的 409 集合，见 §9。

## 6. Authorization before replay

specific Case replay 不得绕过当前 authorization。

顺序：

```text
authenticate
→ strict validate
→ resolve current Family
→ RLS-scoped load Case
→ Case management authorize
→ compute hash
→ shared replay/mismatch/execute
```

EXECUTE transaction 内再次 load/authorize，防止 preflight 与写入间 context drift。

若 Slice 1 final helper强制在 authorization 前 peek，Slice 3 必须 Plan Review/refactor shared helper at approved seam；不得复制第二份 idempotency engine。

## 7. Message transaction

首次 EXECUTE：

```text
BEGIN
set identity/family RLS context
same-key shared lock
second idempotency lookup
re-read Case
re-authorize
INSERT dialogue_messages
INSERT business_audit_events
persist idempotency response snapshot
COMMIT
```

原子集合：
- message
- business audit
- idempotency response

不存在：
- automatic Assertion
- Observation
- case_event
- AI run
- background job

任一失败整体 rollback。

## 8. Internal Evidence transaction

```text
BEGIN in authorized family/case context
→ revalidate actor account↔person binding, Case 真实属于 Family, and Case/Family/Purpose via authorize(CASE_READ, FAMILY_MANAGEMENT, specific Case)
→ validate subject/source Person refs
→ gate every non-null subject/source Person against the existing compliance rules (subject === source checks once)
→ validate provenance source against the frozen 8-row Slice 3 admissibility matrix
→ validate guardian/source/subject relationship where required
→ validate source message
→ validate time/value/validity/supersedes
→ optional conflict-group annotation
→ INSERT exact evidence row
→ INSERT business audit
→ COMMIT
```

当前没有 public caller，也没有 FACT caller。

## 9. Anti-enumeration

specific Case message：
- current Family无法合法解析：沿用 Slice 1 final Family error，即 HTTP 409 `CURRENT_FAMILY_AMBIGUOUS`（与 `IDEMPOTENCY_PAYLOAD_MISMATCH` 并列构成 409 集合；不得改成 404、不得吞掉 ambiguity、不得猜 Family）；
- Family 已合法解析但 Case 不存在/cross-family/Case actor无权：沿用 Slice 2 final indistinguishable `CASE_NOT_FOUND`；
- response 不含目标 Family/Case内部字段。

## 10. Audit

`case_events` 不扩展。

`business_audit_events`：
- MESSAGE_RECORDED / DIALOGUE_MESSAGE
- ASSERTION_RECORDED / ASSERTION
- OBSERVATION_RECORDED / OBSERVATION

metadata = `{}`；禁止 raw message/evidence content/value/PII。

## 11. Implement Gate

Slice 1/2 final contract未满足时固定：

```text
BLOCKED — SLICE 3 IMPLEMENTATION DEPENDENCY
```

不得临时改 Slice 1/2 schema/authorization/RLS/idempotency 来让 Slice 3继续。

## W2 初次提交及回执

- 复用 `CASE_READ + FAMILY_MANAGEMENT + specific Case`、真实 Session 账户/Person 和当前 Family RLS。任何无权 Case 均采用现有统一 404。W2 限当前 `OPEN/INTAKE` 主案及提交预期版本。
- `W1_CREATED` 的建案凭据在取得 Family/Case 锁前由既有 W1 命令记录验证。校验当前账户、Family 和普通开始请求 hash，要求有效 201 回执及同案 ID。W1 200、其他来源或失配走无标识的 409。可见目标 Case 的授权必须先于返回该业务错误。
- POST 复用 `CASE_MESSAGE_CREATE` 键命名空间，保留普通消息请求 hash。W2 hash 涵盖当前身份上下文、Family、Case、用途、提交来源、版本和原文。W2 在请求事务中按既有 Message 幂等锁与 Family/Case 事务锁保护判断，等待后通过已认证 Bearer 会话的 epoch 和有效期、账户状态及 CASE_READ 重新核实当前权限，再确认主案和版本。会话轮换后只有新会话可继续同一个有效幂等意图。成功重放不得绕过这些检查。写入原文、来源、业务审计和最小成功回执为同一事务。
- GET 通过原 `Idempotency-Key` 取最小回执，使用会话 epoch、账户状态、授权、Case 与来源一致的只读快照。只准当前账户与当前主案版本匹配的 W2 回执。无匹配回执返回 `{receipt:null}`，不能指导无条件换键。存储记录异常按失败处理。响应和日志均不回显原文及幂等键。
