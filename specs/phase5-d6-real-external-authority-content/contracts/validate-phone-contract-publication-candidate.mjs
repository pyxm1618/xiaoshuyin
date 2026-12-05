// Offline preparation only; never writes a publication or manufactures a proof.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hashPayload } from '../../../packages/domain/src/idempotency.ts';
import { resolvePhoneUseContractContent } from '../../../packages/scenes/digital-use/phone-use-contract-content.ts';
import { prepareOwnerSelectedPhoneContractVersion } from './prepare-phone-contract-disposition.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const candidate = JSON.parse(await readFile(new URL('./phone-contract-publication-candidate.json', import.meta.url), 'utf8'));
assert.equal(candidate.preparationStatus, 'PREPARED_NOT_REGISTERED');
assert.equal(candidate.productionApproval, false);
assert.equal(candidate.approvalRecords, null);
assert.equal(candidate.releaseExecution, 'NOT_EXECUTED');
assert.equal(candidate.ownerDecisionIsProfessionalApproval, false);
const document = await readFile(new URL('../../../' + candidate.source.document, import.meta.url));
assert.equal(createHash('sha256').update(document).digest('hex'), candidate.source.documentSha256);
const transcription = await readFile(new URL('../../../' + candidate.source.transcription, import.meta.url), 'utf8');
// Git identities are optional only in a tar-only verification container.
if (process.env.D6_ARCHIVE_ONLY !== 'true') {
  for (const [path, blob] of [[candidate.source.transcription, candidate.source.transcriptionGitBlob],
    [candidate.source.contentModule, candidate.source.contentModuleGitBlob]]) {
    assert.equal(execFileSync('git', ['hash-object', path], { cwd: root, encoding: 'utf8' }).trim(), blob);
  }
}
assert.equal(candidate.publicationBindings.length, 2);
assert.deepEqual(candidate.publicationBindings.map(({ asset }) => asset), ['EXAMPLES', 'FAQ']);
for (const binding of candidate.publicationBindings) {
  const content = resolvePhoneUseContractContent(binding.contentVersion);
  assert.equal(binding.scenePackageVersion, 'v1');
  assert.equal(binding.sourceBlob, content.meta.sourceBlob);
  const asset = binding.asset === 'EXAMPLES' ? content.examples : content.faq;
  assert.equal(binding.contentHash, hashPayload(asset));
  const texts = binding.asset === 'EXAMPLES' ? content.examples.map(({ sourceText }) => sourceText) : [content.faq.sourceText];
  for (const text of texts) assert.equal(transcription.includes(text), true);
}
const original = resolvePhoneUseContractContent('phone-use-contract-v1');
const originalHash = hashPayload({ examples: original.examples, faq: original.faq });
const prepared = prepareOwnerSelectedPhoneContractVersion(original);
assert.equal(hashPayload({ examples: original.examples, faq: original.faq }), originalHash, 'Original content was mutated');
assert.equal(prepared.examples.length, 4);
assert.deepEqual(prepared.faq.topics, original.faq.topics, 'Required FAQ topic identities changed');
assert.deepEqual(prepared.heldFaqTopics, candidate.heldFaqAnswers);
assert.equal(candidate.faqAcceptance, 'NOT_COMPLETE_WHILE_ANSWERS_HELD');
assert.equal(candidate.proposedPublicationBindings.length, 2);
for (const binding of candidate.proposedPublicationBindings) {
  assert.equal(binding.contentVersion, prepared.proposedContentVersion);
  assert.equal(binding.sourceBlob, original.meta.sourceBlob);
  assert.equal(binding.contentHash, hashPayload(binding.asset === 'EXAMPLES' ? prepared.examples : prepared.faq));
}
assert.equal(prepared.examples.find(({ id }) => id === 'EXAMPLE_2').sourceText.includes('如果爸爸打人，则要赔偿孩子一台游戏机'), false);
assert.equal(prepared.faq.sourceText.includes('如果严格按照程序和步骤，孩子是不会变回去的'), false);
assert.equal(prepared.faq.sourceText.includes('那么它不会对孩子造成负面'), false);
assert.equal(prepared.productionApproval, false);
console.log('D42 PUBLICATION PREPARATION VERIFIED: exact v1 provenance and v2 disposition; 4 examples/15 topic identities retained, 2 answers held; no approval or release executed');
