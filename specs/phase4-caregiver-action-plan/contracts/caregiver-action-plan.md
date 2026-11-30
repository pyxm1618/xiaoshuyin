# Caregiver Action Plan and Goal Review contract candidate

Review the proposed [OpenAPI contract](caregiver-action-plan.openapi.yaml) against the approved V1 Product Case E and U07–U10, U12–U13 and U15, V1-C03, C05–C12, C15–C16, C20, C28 and C37, and Technical §§6.7–6.8, 7.3, 12.8, 25, 28.3–28.4 and 29.2. The contract covers the nine remaining operations in **FR-001–FR-006**. T003 stays open pending independent review and the planned runtime RED evidence. The existing catalog's OpenAPI contract remains its own implementation boundary.

## Exact version, actor and sources

- Each write uses the current Case version from `If-Match` and the existing idempotency contract. Scope and current authority precede replay. A matching replay returns the original receipt after that recheck. A changed request under a consumed key conflicts. Exact IDs, versions and hashes must agree with the stored objects. The URL-bound Intervention code is checked against the exact selected release.
- An authenticated caregiver supplies their own execution context. The server derives the actual owner and confirmation actor, sources the task actions and applicable conditions from the selected professional version, and validates age, Consent, Compliance, Safety and authority. The input accepts neither child action assignments nor child confirmations. A caregiver report about someone else retains its source and purpose.
- `GET /api/v1/plans/{id}` uses a PlanVersion ID. Authorized predecessors are reachable by exact ID under a fresh scope check. A predecessor link is exposed only when its existence can be disclosed to the caller. Lifecycle and `reviewState` remain independent. Plan confirmation names both its version and content hash. Historical snapshots identify the original Goal and Formulation even if their authority has since changed.
- Checkins distinguish execution status, barriers, observations and new concerns. They link exact scoped records, with author identity derived by the server. An empty source list never proves a substantive finding. A report attached to another PlanVersion or Case cannot support this version. An absent checkin gives Review execution `UNKNOWN`.
- The Review exposes `review_scope: CASE_OVERALL`, the original Goal and Formulation, observed execution and separate benefit, protective and adverse evidence. The caregiver's requested action is subject to the Common Core command and current authority. `CONTINUE` requires unchanged viable basis, `ADJUST_PLAN` requires a supported reason and a future version, and `REASSESS` requires material evidence affecting primary formulation. Other authorized next actions retain the owners in Technical §6.8. No completion can be inferred from approaching a due date or from a source-less claim of improvement.
- A successful completion persists the rationale and exact validated source references on its immutable Review version. The completion receipt and an authorized history read return the same `completionBasis` for that version. The history uses the stored rationale even after a newer review. Opening a Review returns a null basis. Recheck current read authority for the basis and its sources before returning either field. If the basis cannot be disclosed, return null without exposing it or altering the stored history.
- A `USER_INITIATED_RETURN` schedule is an actual next review point. An active Plan requires a schedule. The queue and any requisite job effect use the same business transaction as activation. A schedule entry does not furnish authority for an outside-family channel or an outbound contact.

### T005 command and read boundary

- Propose explicit `CASE_SELECT_INTERVENTION` and `CASE_PROPOSE_PLAN` authorization actions in the existing Common Core owner. Each mutation requires current active Account and Person binding, current Family management authority, a primary open Case in PLANNING, and the applicable verified adult or guardian decision. Same-Family membership, a valid read, a prior receipt and an actor ID in a request cannot grant either mutation.
- Evaluate a fixed whole-number professional review day N in the interval from N elapsed days inclusive to N+1 elapsed days exclusive at proposal time. An elapsed day is 24 hours. Variable windows and fractional bounds use exact elapsed duration.
- The version view projects the stored Plan task instructions, which have no execution Task ID or execution state. The tasks operation continues to return real Task records. Creation or reading of a draft does not materialize execution rows or imply a child signature, child cooperation or activation. The caregiver owns every step and the collaborator list is empty.
- Keep the 045 app-role read perimeter. Runtime selection and proposal need a narrowly authorized writer and the existing transactional idempotency owner. A SQL writer must bind trusted current eligibility evidence to the exact Case, scope, Goal, Formulation, release and actor. An app-role JSON assertion of `allowed: true` is insufficient. Recheck current read rights to every returned source before projecting a Goal snapshot. The original Goal, Plan and source references remain intact when disclosure is unavailable.

## Error and recovery review

| Class | Behavior to freeze |
|---|---|
| 401 | Missing current authenticated authority. Existing `UNAUTHENTICATED` contract. |
| 404 | No authorized scope for target resource. Return only the normal error envelope and collapse unauthorized target lookup into absent. |
| 409 | Current family ambiguity, version or phase conflicts, Eligibility unavailable/blocked, invalid execution basis, Safety, unavailable next-action authority and idempotency conflict. Reuse the applicable owner error and freeze exact mappings before implementing the corresponding route. |
| 422 | Invalid structural request or conditionally required input. Preserve the runtime validation envelope, including supported error details. |
| 500 | Unexpected infrastructure failure. Preserve transaction rollback and the internal-error contract. |

## Remaining contract decisions

- Pin the production definition and effective professional/Consent/Compliance source owners, and independently review which caregiver-specific inputs are permitted for the exact approved action. The proposed execution inputs are caregiver-provided context and carry no approval of their own.
- Freeze exact failure bodies and DTO constraints after the owned proposal/activation call sites are designed, including source type names from the existing Evidence owner and safe disclosure of history where the caller's current authority changes.
- Resolve `WAIT`, `PAUSE`, `MAINTENANCE`, `OUT_OF_SCOPE`, `REFERRAL` and `SAFETY_HOLD` delegation at their own authority seams. This ordinary Review completion shape offers `CONTINUE`, `ADJUST_PLAN` and `REASSESS`. Evidence is preserved if a required external owner is unavailable.
