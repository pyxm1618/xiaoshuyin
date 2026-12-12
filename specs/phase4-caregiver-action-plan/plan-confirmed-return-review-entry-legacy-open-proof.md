# 已约回访的复盘入口核对旧未结算记录｜Plan

[冻结规格](spec-confirmed-return-review-entry-legacy-open-proof.md)。T007 CASE_OVERALL，Mode B 有限补件，消费范围为原 #425。

- `091_phase4_caregiver_confirmed_return_pending_review.sql` 新增 `app.read_caregiver_case_review_reservation(text,text,bytea)`。只在原 `CASE_READ` 签名读协议下工作，复用 076 验证器、密钥期限、会话及本人 Action Plan 检查。新函数在已验证作用域下把签名的 Case 版本与本事务持锁 Case 比对，并校验本人成年资料已生效。函数由 migrator 持有，锁定 `search_path`，仅授现行 `xiaoshuyin_app` 调用。沿原 `reviews` 的 FORCE RLS 和权限。
- 用 073 的 case-wide 判据查当前 Case/Family 的未结算 `CASE_OVERALL`，查询集与已有唯一未结算索引对应。合法行的 `case_overall_open_snapshot` 是否为空只用于内部区分 `LEGACY_RESERVATION` 与 `PENDING_SNAPSHOT`。只有真实无行时返回 `NONE`。同案其他 Plan 或主体的预留仍占该 Case 的开启资格，其他 scope 或其他 Case 不占。返回有限枚举，不返回行和内容。
- 在 #425 的现有 Domain/service 路径，只用新凭据替换 `CURRENT_CONFIRMED_RETURN_REVIEW_ENTRY` 的 pending 判定。GET 验过原 Case、披露、`CASE_OPEN_REVIEW` 条件并在同一已锁事务读取；只有严格解码的 `NONE` 能继续走原视图。两种预留统一本来的最小 `UNAVAILABLE`。无值、未知、签名或读取失败不进入可开启分支。原 076 getter 独立保留快照语义，原 073 和原 POST 的验证顺序由回归锁定。
- 实施在 091 的 EXACT 归属合入 Main 并获开发授权后，续原 #425 分支。复核所需真实前驱、原红测及原六 Blob。详见 [Checklist](checklist-confirmed-return-review-entry-legacy-open-proof.md) · [Tasks](tasks-confirmed-return-review-entry-legacy-open-proof.md) · [Analyze](analysis-confirmed-return-review-entry-legacy-open-proof.md)。
