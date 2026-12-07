# Successor Admission: A2001 Controlled Real Route

**Feature**: `028-task-model-registry-foundation`  
**Status**: `IMPLEMENTED_CANDIDATE` — pending independent Audit 2 and Owner merge  
**Scope**: one bounded post-freeze integration into the feature's existing three production paths  
**Production activation**: **NOT AUTHORIZED**; real family and real child processing remain denied

## Authorization and record boundary

Owner authorization (2026-12-07): after the controlled Eval passes and other admission conditions are met, continue formal successor development without repeating completed investigation, planning or verification.

Joint handoff: [PR #361 comment 7455772875](https://github.com/pyxm1618/xiaoshuyin/pull/361#issuecomment-7455772875) — only with actual evidence, a lawful use, budget and Owner development authorization, implement public `ELIGIBLE` as a limited real integration in the original 028 feature under #330; use Mode B only if a new path is truly necessary. Internal `SYNTHETIC` MATCH must not be promoted.

Controlled Eval authorization and receipt: [PR #322 comment 7479248912](https://github.com/pyxm1618/xiaoshuyin/pull/322#issuecomment-7479248912). The sanitized receipt is [tests/evidence/a2001-real-route-admission.json](../../tests/evidence/a2001-real-route-admission.json).

This file is an additional successor record. It does not modify the frozen foundation blobs `spec.md`, `plan.md`, `checklist.md` or `tasks.md` recorded in [tests/evidence/task-model-registry-foundation.json](../../tests/evidence/task-model-registry-foundation.json). It uses the same feature and the same three admitted production paths. The foundation's empty production boundary and its prohibition on foundation-scope real route registration remain the foundation baseline; this successor is the separately authorized real composition contemplated for FR-004/FR-005/FR-009 and V07, limited to the single route below.

## Admitted route and evidence

Route version: `sha256:603267baa58ced225304cf6fb7a3da37dfe586d0c88113d4b3e3e2c9c28ea8e9`

| Field | Value |
|---|---|
| Task role | `bounded_decision` only |
| Provider / model | `bailian` / `deepseek-v4.1-flash-1017` |
| Model revision | `deepseek-v4.1-flash-1017` (dated model identifier; no floating alias) |
| Region | `cn-beijing` |
| Capabilities | structured output `true`; streaming `false`; tool calling `false` |
| Per-call timeout | `60000` ms |
| Output cap | `512` tokens |
| Context budget | total `4608`; reserve `512`; memory/RAG/recent conversation `0` |
| Operational budget | one foreground call; zero retries; chain deadline `1800000` ms; input `4096`; output `512`; cost cap `0.013 CNY per_call` |
| Eval version | `a2001-reply-intent-task-content-v3` |
| Price version | `a2001-bailian-price-2026-12-02` |
| Fallback | `NONE`; no alternatives |
| Evidence source | `ACTUAL` |
| Evidence validity | `2026-12-07T00:00:00Z` inclusive to `2027-03-07T00:00:00Z` exclusive |

Required evidence kinds and exact references:

- `CAPABILITIES` `a2001-bailian-capabilities-20261207@v1`
- `PIN` `a2001-bailian-pin-20261207@v1`
- `PRICE` `a2001-bailian-price-20261207@a2001-bailian-price-2026-12-02`
- `REGION` `a2001-bailian-region-20261207@v1`
- `TASK_EVAL` `a2001-bailian-task-eval-20261207@v1`
- `TERMS` `a2001-bailian-terms-20261207@a2001-bailian-terms-2026-12-02`
- `USE_POLICY` `a2001-controlled-eval-use-policy-20261207@a2001-controlled-eval-policy-v1`

The `USE_POLICY` and `TERMS` scopes admit only purpose `a2001_reply_intent`, data class `SYNTHETIC`, external processing, and no field IDs, in region `cn-beijing`. They do not admit `REAL_FAMILY` or `REAL_CHILD`. A request that additionally requires an `externalAiDataPolicyVersion` is not admitted for this synthetic-only route and refuses `EVIDENCE_MISSING`; no real-data external policy is claimed here.

## Requirements

- **FR-S01** The public registry may return `ELIGIBLE` for exactly the `bounded_decision` route above, with exact route-version binding, when the intended use is exactly the admitted controlled-synthetic scope. Every other role remains `ROUTE_MISSING`; every other version remains `VERSION_MISMATCH`.
- **FR-S02** Evidence provenance is explicit. A registry snapshot declares `SYNTHETIC` or `ACTUAL`; every fact must match that declared source. The public production snapshot uses `ACTUAL` only. An internal `SYNTHETIC` MATCH cannot become public `ELIGIBLE`.
- **FR-S03** The public resolvers require a deterministic epoch-millisecond `now` argument and revalidate the bounded evidence window on every call. Missing, malformed or out-of-window time refuses; no current-time access is introduced.
- **FR-S04** All foundation refusals, precedence, version binding, budget/capability/region/purpose/field checks, `NONE` fallback, immutable metadata, safe diagnostics, export shape and architecture boundaries remain unchanged. `REAL_FAMILY` and `REAL_CHILD` are denied before use-scope comparison.
- **FR-S05** The sanitized actual Eval receipt binds the route and evidence: 30/30 attempts, main 24/24, repeat 4/4, probe 2/2, schema 30/30, usage 30/30; priced usage `106132` micro-CNY; reservation retained `201684` micro-CNY; actual invoice `UNVERIFIED`; no raw request/response bodies; request IDs are SHA-256 digests. This is controlled Eval evidence, not production data-processing approval.

## Acceptance

- **AS-S01** The exact admitted request resolves `ELIGIBLE` at both validity boundaries and returns frozen, immutable route metadata; repeated reads agree.
- **AS-S02** Real family, real child, wrong purpose, wrong data class, extra fields, wrong region, wrong policy version, unsupported capability and below-route budget all refuse with the existing categories.
- **AS-S03** Synthetic-version and synthetic-snapshot attempts cannot yield public `ELIGIBLE`; missing/invalid/stale/denied/mutated evidence and wrong route versions remain refusals; no runtime wiring, I/O or new export appears.

- **SC-S01** The route version independently recomputed by the test oracle equals `sha256:603267baa58ced225304cf6fb7a3da37dfe586d0c88113d4b3e3e2c9c28ea8e9`.
- **SC-S02** The exact controlled-synthetic request is the only `ELIGIBLE` public result; all negative cases are explicit refusals.
- **SC-S03** The architecture boundary still admits exactly three registry files, forbids I/O/time/runtime loading/wiring, and the public module still exports only `resolveTaskModelRoute` and `resolveTaskModelFallback`.

## Implementation task

- [ ] **T2808** [REQ:V1-C20, V1-C24, V1-C27, V1-C41; V1技术设计 §19–21/§32.13/§40; FR-004, FR-005, FR-009; FR-S01–S05; AS-S01–S03; SC-S01–S03] Integrate the A2001 controlled real route and sanitized evidence
  - Implementation: `apps/server/api/src/ai/task-model-registry/resolve.ts` (explicit evidence source), `apps/server/api/src/ai/task-model-registry/index.ts` (frozen admitted route, actual evidence, deterministic `now`, public `ELIGIBLE` only on exact MATCH). No new production path.
  - Tests: `tests/ai/task-model-registry.test.ts`, `tests/architecture/task-model-registry-boundary.test.ts`.
  - Evidence: `tests/evidence/a2001-real-route-admission.json`.
  - Change binding: `.specify/change-bindings/028-a2001-real-route-admission.json` (schema 2, `FEATURE_IMPLEMENTATION`, the two owned paths actually changed).
  - Verification: `node scripts/typecheck-all.mjs`; `node scripts/guard-static.mjs`; targeted Vitest for the two registry suites; existing embedding/reranker/dense contract and architecture tests; `node .specify/scripts/validate-governance.mjs`; `node .specify/scripts/validate-change-governance.mjs --base <main> --head HEAD`; exact-head hosted CI; independent Audit 2. All tasks remain unchecked until lawful closeout.

## Non-goals

No new production path, provider adapter, SDK, runtime execution, Context Builder, AI Task Runtime, prompt, schema execution, retry, fallback activation, billing claim or production route for any other role. No real family or real child data. No change to Authority Docs, ownership registry, foundation frozen blobs, other slices or CI. The actual invoice remains `UNVERIFIED`; reservations remain retained.
