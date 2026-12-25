# 038 U18 · acceptance checklist

Review points, not an Audit 2 declaration:
- Verify a genuinely issued 201, full logout, new session without ID, explicit history selection, original bytes and original expiry. Replay must not duplicate or renew.
- Verify owner/outsider, cross-family and selector separation; legacy surviving proven files versus swept unproven history; owner-proven but withdrawn, expired, replaced or removed source.
- Check 50 + 2 keyset pagination at an identical microsecond, current files only, no-store, no unnecessary identity or sensitive fields; real DB failures must not masquerade as a business result.
- Verify forced RLS under the unprivileged runtime, deletion and staff regressions, frozen OpenAPI, inventory and independent exact-path governance. Integration acceptance must run on its true target and tested merge tree.
