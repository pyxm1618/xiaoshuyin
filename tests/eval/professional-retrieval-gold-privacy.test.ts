import { expect, test } from "vitest";
import { checkGoldPrivacy } from "../../packages/contracts/src/professional-retrieval-gold";

test.each([
  { context: { family_id: "isolated-id" } },
  { query_text: "privacy-fixture@example.invalid" },
  { nested: [{ rationale: "号码 13800000000" }] },
  { note: "-----BEGIN PRIVATE KEY-----" },
  { query_origin: { private_chat: "isolated fixture" } },
])("returns a stable error without echoing restricted input", (input) => {
  expect(checkGoldPrivacy(input)).toEqual({ status: "STRUCTURE_INVALID", error: "PRIVACY_GUARD_FAILED" });
});

test("mechanical privacy checks cannot attest permitted use", () => {
  expect(checkGoldPrivacy({ query_text: "示例术语", reviewer_identity_ref: "professional-reference" }))
    .toEqual({ status: "MECHANICAL_ONLY", privacyAttestation: "UNAVAILABLE" });
});
