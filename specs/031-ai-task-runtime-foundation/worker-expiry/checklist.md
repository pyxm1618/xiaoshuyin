# Worker expiry planning checklist

- [x] Scope is bounded automatic expiry, including when no user or queue request occurs.
- [x] Original 074 determines deadline precedence and preserves actual send evidence.
- [x] FORCE RLS selection, locking, transition and returning are specified under the actual worker session.
- [x] The isolated worker has one aggregate command, no ordinary table or body access, and no invented user context.
- [x] Startup, bounded recurrence, overlap refusal, concurrent workers, failures and shutdown have direct acceptance cases.
- [x] Two exact paths are identified. Other role provisioning and live operation use separately authorized installation.
