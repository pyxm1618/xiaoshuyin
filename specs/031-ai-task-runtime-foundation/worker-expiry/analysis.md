# 031 Worker expiry · Independent Audit 1

**PASS and Planning Freeze recorded on 2026-12-13.** Planning AI 2 reviewed the two-path expiry subset. The reviewed Spec Freeze commit is `35bf57e02c314786c68c4fcdbe782f109335a2e1`, from Main `a0f59372ebeef2f253662607297eb49b5385cbfc`.

| Frozen artifact | Git Blob |
| --- | --- |
| spec.md | `b5c1d54324f5ddac520bdfd637f8ddbeb4b33e8c` |
| plan.md | `b250e38c6bc294cbff3436964eae841a27771011` |
| checklist.md | `7cb91c5a6fbeeba75fdfc21d6869e5939c674ffb` |
| tasks.md | `7ad581ae7c63e3cc03c5be6a7b01fdc0d3322e83` |

071's original execution policy uses Family, actor and purpose. It cannot discover expired work without user settings. 074 already has the exact row lock, post-lock database clock, deadline precedence and UNKNOWN attempt conversion. Reusing that transition under a policy limited to the dedicated worker session preserves the original logic and FORCE RLS. Only the definer reaches the privileged relation. The dedicated private schema limits what the login can call without opening the app schema. No migration or existing login acquires broad new privileges. The protected 074 function and prior policies are immutable inputs.

FR-1 and AS-1 map to WE-02 and WE-03, with a real started process plus independent row readback. FR-2 and AS-2 map to WE-01 through WE-03, including rollback, 074 post-image visibility, contention and bounded stop. FR-3 and AS-3 map to WE-01, WE-03 and WE-04, with exact grants, legacy receipt regression and zero real model or public ingress effects.

The two EXACT paths are approved for the admission proposal, subject to Owner merge and protected Main readback. Implementation must establish the actual FORCE RLS behavior, exact worker grants and PG18 evidence before Audit 2. An unresolved RLS policy or post-image failure returns to planning rather than granting general access. Separate operations approval still governs any persistent worker login or live startup.
