#!/usr/bin/env node
// Finite, Node-only interpreter. A consumer runs the version stored at its trusted base.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
export const POLICY = '.specify/authority-139-compatibility.json';
export const EVIDENCE = 'tests/evidence/authority-139-compatibility.json';
export const HELPER = '.specify/scripts/authority-139-compatibility.mjs';
export const TEST = 'tests/domain/authority-139-contracts.test.ts';
const DOC = 'Docs/V1技术设计.md';
const REGISTRY = '.specify/authority-unit-registry.json';
const OPENAPI = 'packages/generated/openapi.json';
const HEADING = '### 28.3 Case / Scene / Problem Formulation';
const CHANGED = ['002-case-core\0Requirements', 'common-core-goal-confirmgoal-runtime\0Requirements'];
export const TARGETS = [
    ['002-case-core', 'Requirements', '## Requirements'],
    ['002-case-core', 'W1 普通开始（2026-11-30）', '## W1 普通开始（2026-11-30）'],
    ['003-evidence-core', 'Requirements', '## Requirements'],
    ['003-evidence-core', 'W2 首份问题陈述与恢复', '## W2 首份问题陈述与恢复'],
    ['007-case-primary-switch', '12. Requirements', '## 12. Requirements'],
    ['008-problem-formulation-core', '15. Requirements', '## 15. Requirements'],
    ['008-problem-formulation-core', '9.7 读取当前 formulation（public）', '### 9.7 读取当前 formulation（public）'],
    ['012-digital-use-assessment-runtime', '12. API Contract Surface', '## 12. API Contract Surface'],
    ['012-digital-use-assessment-runtime', '21. Functional Requirements', '## 21. Functional Requirements'],
    ['030-dialogue-run-ingress', 'Scope', '## Scope'],
    ['030-dialogue-run-ingress', 'Public message and run contract', '### Public message and run contract'],
    ['common-core-goal-confirmgoal-runtime', 'Requirements', '## Requirements'],
    ['phase4-caregiver-action-plan', 'Requirements', '## Requirements'],
];
const OPERATIONS = [
    ['post', '/api/v1/cases', 'createCase'], ['get', '/api/v1/cases', 'listCases'],
    ['get', '/api/v1/cases/{id}', 'getCase'], ['post', '/api/v1/cases/{id}/messages', 'createCaseMessage'],
    ['post', '/api/v1/cases/{id}/assessments', 'startDigitalUseAssessment'],
    ['get', '/api/v1/cases/{id}/scene', 'getDigitalUseScene'],
    ['get', '/api/v1/cases/{id}/scene/nodes/{nodeCode}', 'getDigitalUseSceneNode'],
    ['post', '/api/v1/cases/{id}/scene/nodes/{nodeCode}/responses', 'completeDigitalUseSceneNode'],
    ['get', '/api/v1/cases/{id}/problem-formulations/current', 'getCurrentProblemFormulation'],
    ['post', '/api/v1/cases/{id}/problem-formulations/{version}/confirm', 'confirmProblemFormulation'],
    ['post', '/api/v1/cases/{id}/problem-formulations/{version}/dispute', 'disputeProblemFormulation'],
    ['post', '/api/v1/cases/{id}/problem-formulations/{version}/corrections', 'correctProblemFormulation'],
    ['post', '/api/v1/cases/{id}/goals', 'mutateGoal'],
    ['get', '/api/v1/cases/{id}/interventions', 'listCaregiverInterventionOptions'],
    ['post', '/api/v1/cases/{id}/interventions/{code}/select', 'selectCaregiverIntervention'],
    ['post', '/api/v1/cases/{id}/switch-primary', 'switchPrimaryCase'],
];
const STABLE_OPERATIONS = {
    '002-case-core\0W1 普通开始（2026-11-30）': ['createCase'],
    '003-evidence-core\0Requirements': ['createCaseMessage'],
    '003-evidence-core\0W2 首份问题陈述与恢复': ['createCaseMessage', 'getInitialProblemStatementReceipt'],
    ['007-case-primary-switch' + '\0' + '12. Requirements']: ['switchPrimaryCase'],
    ['008-problem-formulation-core' + '\0' + '15. Requirements']: ['getCurrentProblemFormulation', 'confirmProblemFormulation', 'disputeProblemFormulation', 'correctProblemFormulation'],
    ['008-problem-formulation-core' + '\0' + '9.7 读取当前 formulation（public）']: ['getCurrentProblemFormulation'],
    ['012-digital-use-assessment-runtime' + '\0' + '12. API Contract Surface']: ['startDigitalUseAssessment', 'getDigitalUseScene', 'getDigitalUseSceneNode', 'completeDigitalUseSceneNode'],
    ['012-digital-use-assessment-runtime' + '\0' + '21. Functional Requirements']: ['startDigitalUseAssessment', 'getDigitalUseScene', 'getDigitalUseSceneNode', 'completeDigitalUseSceneNode'],
    '030-dialogue-run-ingress\0Scope': ['createCaseMessage', 'getDialogueRun'],
    '030-dialogue-run-ingress\0Public message and run contract': ['createCaseMessage', 'getDialogueRun'],
    'phase4-caregiver-action-plan\0Requirements': ['listCaregiverInterventionOptions', 'selectCaregiverIntervention'],
};
const CONTRACTS = {
    CASE_RETURN_READ: {
        path: 'tests/authority-contracts/139-case-read.json', feature: '002-case-core'
    },
    GOAL_CURRENT_READ: {
        path: 'tests/authority-contracts/139-goal-read.json', feature: 'common-core-goal-confirmgoal-runtime'
    },
};
const FIELDS = ['id', 'status', 'phase', 'primary', 'version', 'createdAt', 'updatedAt'];
const CASE_READ_ENDPOINT = 'GET /api/v1/cases/:id/return-summary';
const CASE_READ_OPERATION = 'getCaseReturnSummary';
const assert = (ok, message) => {
    if (!ok)
        throw new Error('AUTH139: ' + message);
};
const canonical = (v) => JSON.stringify(v, (_, x) => x && !Array.isArray(x) && typeof x === 'object'
    ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : x);
export const digest = (v) => crypto.createHash('sha256').update(typeof v === 'string' ? v : canonical(v)).digest('hex');
function git(root, ...args) { return execFileSync('git', args, {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024
}).trimEnd(); }
function commit(root, ref) { const sha = git(root, 'rev-parse', '--verify', ref + '^{commit}'); assert(/^[a-f0-9]{40}$/.test(sha), 'invalid commit identity'); return sha; }
function text(root, ref, p) { return execFileSync('git', ['show', ref + ':' + p], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024
}); }
function object(root, ref, p) { return git(root, 'rev-parse', ref + ':' + p); }
function json(root, ref, p) { return JSON.parse(text(root, ref, p)); }
function sameSet(a, b) { return Array.isArray(a) && a.length === b.length && new Set(a).size === a.length && a.every(x => b.includes(x)); }
function keys(value, names, label) { assert(value && sameSet(Object.keys(value), names), label + ' has missing/extra fields'); }
function sha(value, label) { assert(/^[a-f0-9]{40}$/.test(value), label + ' must be an exact Git blob'); }
function hash(value, label) { assert(/^[a-f0-9]{64}$/.test(value), label + ' must be an exact SHA256'); }
// The normal implementation artifacts remain registered for the ordinary gate.
// The two fixed alternate contracts are valid only in this finite document-only mode,
// and must be explicitly registered on the protected base requirement.
function authorityOnlyArtifactsMatch(target, feature, id) {
    const key = feature + '\0' + id;
    if (!CHANGED.includes(key)) return target.compatibilityArtifacts === undefined;
    const contract = Object.values(CONTRACTS).find(c => c.feature === feature);
    return Boolean(contract && sameSet(target.compatibilityArtifacts, [contract.path]));
}
function section(content, heading, shallow = false) {
    const lines = content.split('\n');
    const hits = lines.flatMap((x, i) => x === heading ? [i] : []);
    assert(hits.length === 1, 'missing/ambiguous selector ' + heading);
    const start = hits[0], level = heading.match(/^#+/)[0].length;
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
        const m = lines[i].match(/^(#{1,6}) /);
        if (m && (shallow || m[1].length <= level)) {
            end = i;
            break;
        }
    }
    return {
        value: lines.slice(start, end).join('\n'), outside: [lines.slice(0, start).join('\n'), lines.slice(end).join('\n')]
    };
}
export function validatePolicy(policy) {
    keys(policy, ['schemaVersion', 'authorityUnitId', 'transitions'], 'policy');
    assert(
        policy.schemaVersion === 1 &&
        policy.authorityUnitId === 'AUTH-V1T-139' &&
        Array.isArray(policy.transitions),
        'invalid finite policy'
    );
    const seen = new Set();
    const transitions = new Set();
    for (const t of policy.transitions) {
        keys(t, ['id', 'previousDocBlobSha', 'newDocBlobSha', 'topologySha256', 'ownerDecision', 'requirements', 'reviewedTestBlobs', 'contractBlobs'], 'transition');
        assert(
            typeof t.id === 'string' &&
            /^[a-z0-9][a-z0-9-]{2,80}$/.test(t.id) &&
            !seen.has(t.id),
            'duplicate/invalid transition id'
        );
        seen.add(t.id);
        const pair = t.previousDocBlobSha + '\0' + t.newDocBlobSha;
        assert(!transitions.has(pair), 'duplicate exact transition');
        transitions.add(pair);
        sha(t.previousDocBlobSha, 'old Doc');
        sha(t.newDocBlobSha, 'new Doc');
        assert(t.previousDocBlobSha !== t.newDocBlobSha, 'unchanged Doc grant');
        hash(t.topologySha256, 'topology');
        assert(typeof t.ownerDecision === 'string' && t.ownerDecision.trim(), 'missing reviewed Owner decision');
        assert(
            Array.isArray(t.requirements) &&
            sameSet(t.requirements.map(r => r.feature + '\0' + r.requirementId), CHANGED),
            'transition must review exactly two real requirements'
        );
        for (const r of t.requirements) {
            keys(r, ['feature', 'requirementId', 'beforeSpecBlob', 'afterSpecBlob', 'beforeRequirementSha256', 'afterRequirementSha256'], 'reviewed requirement');
            sha(r.beforeSpecBlob, 'before Spec');
            sha(r.afterSpecBlob, 'after Spec');
            hash(r.beforeRequirementSha256, 'before requirement');
            hash(r.afterRequirementSha256, 'after requirement');
            assert(r.beforeRequirementSha256 !== r.afterRequirementSha256, 'real change cannot be called compatible');
        }
        keys(t.reviewedTestBlobs, [HELPER, TEST], 'reviewed test sources');
        for (const p of [HELPER, TEST])
            sha(t.reviewedTestBlobs[p], 'reviewed test ' + p);
        keys(t.contractBlobs, Object.values(CONTRACTS).map(c => c.path), 'reviewed fixed contracts');
        for (const p of Object.keys(t.contractBlobs))
            sha(t.contractBlobs[p], 'contract ' + p);
    }
    return policy;
}
export function validateAdmission(root, base, policy) {
    validatePolicy(policy);
    base = commit(root, base);
    if (policy.transitions.length === 0)
        return policy;
    const registry = json(root, base, REGISTRY);
    const unit = registry.documents.flatMap(d => d.units).find(u => u.id === 'AUTH-V1T-139');
    assert(
        unit?.normative &&
        unit.lifecycle === 'IMPLEMENTED' &&
        unit.selector.kind === 'MARKDOWN_SECTION_SHALLOW' &&
        unit.selector.heading === HEADING,
        'admission requires implemented base topology'
    );
    const targets = unit.downstreamBindings.flatMap(b => b.requirements.map(q => ({
        key: b.feature + '\0' + q.id, spec: b.specPath + '/spec.md', selector: q.selector, artifacts: q.requiredArtifacts, compatibilityArtifacts: q.authorityOnlyCompatibilityArtifacts
    })));
    assert(
        unit.downstreamBindings.length === 8 &&
        sameSet(targets.map(t => t.key), TARGETS.map(t => t[0] + '\0' + t[1])),
        'admission requires exact thirteen/eight topology'
    );
    for (const [feature, id, heading] of TARGETS) {
        const t = targets.find(t => t.key === feature + '\0' + id);
        assert(
            t.spec === 'specs/' + feature + '/spec.md' &&
            t.selector.kind === 'MARKDOWN_SECTION' &&
            t.selector.heading === heading &&
            sameSet(t.artifacts, [OPENAPI]) && authorityOnlyArtifactsMatch(t, feature, id),
            'admission topology selector/artifact mismatch (including registered Authority-only artifacts)'
        );
    }
    for (const grant of policy.transitions) {
        assert(grant.previousDocBlobSha === object(root, base, DOC), 'admission old Doc does not match base');
        assert(grant.topologySha256 === digest(unit.downstreamBindings), 'admission topology hash mismatch');
        for (const review of grant.requirements) {
            const t = targets.find(t => t.key === review.feature + '\0' + review.requirementId);
            assert(review.beforeSpecBlob === object(root, base, t.spec), 'admission old Spec does not match base');
            assert(
                review.beforeRequirementSha256 === digest(section(text(root, base, t.spec), t.selector.heading).value),
                'admission old selector does not match base'
            );
        }
        for (const p of [HELPER, TEST])
            assert(grant.reviewedTestBlobs[p] === object(root, base, p), 'admission reviewed test source does not match base');
    }
    return policy;
}
export function checkContracts(root, ref = 'HEAD') {
    ref = commit(root, ref);
    const doc = section(text(root, ref, DOC), HEADING, true).value;
    const api = json(root, ref, OPENAPI);
    const results = [];
    assert(
        sameSet(Object.keys(api.components.schemas.CaseResponse.properties), FIELDS),
        'default CaseResponse seven fields changed'
    );
    for (const [kind, c] of Object.entries(CONTRACTS)) {
        const data = json(root, ref, c.path);
        const auth = data.phase === 'AUTHORITY_ONLY';
        const extra = kind === 'CASE_RETURN_READ'
            ? ['defaultFields', ...(auth ? ['readEndpoint', 'readOperationId'] : [])]
            : ['mutationEndpoint', 'saveAndConfirmSeparate'];
        keys(data, ['schemaVersion', 'kind', 'phase', 'managerOnly', 'sourceDisclosureRequired', 'zeroBusinessWrites', ...extra, ...(auth ? ['authorityUnitSha256', 'requirementSha256'] : [])], 'fixed contract ' + kind);
        assert(
            data.schemaVersion === 1 &&
            data.kind === kind &&
            ['BASELINE', 'AUTHORITY_ONLY'].includes(data.phase),
            'invalid contract phase/kind'
        );
        assert(
            data.managerOnly === true &&
            data.sourceDisclosureRequired === true &&
            data.zeroBusinessWrites === true,
            'read contract weakens actor/source/write boundary'
        );
        const req = section(text(root, ref, 'specs/' + c.feature + '/spec.md'), '## Requirements').value;
        if (kind === 'CASE_RETURN_READ') {
            assert(sameSet(data.defaultFields, FIELDS), 'default read changed');
            // Compare complete entries in the actual §28.3 route table, not path prefixes
            // or prose. The fixed new read binding is required only in AUTHORITY_ONLY.
            const routeTable = doc.match(/^~~~text\n([\s\S]*?)\n~~~$/m);
            const routes = routeTable ? routeTable[1].split('\n') : [];
            const exactRoute = line => routes.filter(route => route === line).length;
            assert(exactRoute('GET  /api/v1/cases/:id') === 1, 'Case GET Authority absent or ambiguous');
            assert(api.paths['/api/v1/cases/{id}']?.get?.operationId === 'getCase', 'published default Case GET binding changed');
            if (auth) {
                assert(data.readEndpoint === CASE_READ_ENDPOINT && data.readOperationId === CASE_READ_OPERATION,
                    'Case return read fixed contract binding changed');
                assert(exactRoute('GET  /api/v1/cases/:id/return-summary') === 1,
                    'independent Case return GET Authority absent or ambiguous');
                assert(req.includes('FR-R2-01') && req.includes('FR-R2-06'), 'R2 requirements outside registered selector');
                const binding = req.split('\n').filter(line => /^FR-R2-01 — /.test(line));
                assert(binding.length === 1 &&
                    binding[0].includes('`' + CASE_READ_ENDPOINT + '`') &&
                    binding[0].includes('独立 operationId `' + CASE_READ_OPERATION + '`'),
                    'FR-R2-01 independent Case return endpoint/operationId binding changed');
            }
        }
        else {
            assert(
                data.mutationEndpoint === 'POST /api/v1/cases/:id/goals' &&
                data.saveAndConfirmSeparate === true,
                'Goal mutation boundary changed'
            );
            assert(req.includes('GCR-013') && req.includes('SAVE | CONFIRM'), 'Goal original mutation contract missing');
            assert(
                auth ? doc.includes('GET  /api/v1/cases/:id/goals/current') : !doc.includes('GET  /api/v1/cases/:id/goals/current'),
                'Goal read authority phase mismatch'
            );
            if (auth)
                assert(req.includes('GRR-001') && req.includes('GRR-009'), 'Goal read requirements outside registered selector');
        }
        if (auth) {
            const clauses = [
                '首批仅服务当前已获目标Case管理权的账号',
                'Case读取权限不自动授予各来源的内容、用途或披露许可',
                '投影不写业务状态',
                '后续所有写命令仍由原业务owner独立重验',
                ...(kind === 'CASE_RETURN_READ' ? [
                    '默认请求保持既有七字段Case基本信息合同',
                    '显式请求获准的回访视图',
                ] : [
                    '分别针对当前基础的SAVE尝试和精确已保存版本CONFIRM的服务端当前判定',
                    'SAVE尝试不证明尚未提交的正文有效',
                ]),
            ];
            for (const clause of clauses) {
                assert(doc.includes(clause), 'missing finite read Authority clause: ' + clause);
            }
            assert(
                data.authorityUnitSha256 === digest(doc) &&
                data.requirementSha256 === digest(req),
                'stale normative test subject'
            );
        }
        results.push({
            kind, path: c.path, phase: data.phase
        });
    }
    return results;
}
function verifyRequirementConvergence({ root, base, head, impact, registered, grant, api }) {
    const stable = {};
    for (const r of registered) {
        const t = impact.downstream.find(t => t.feature + '\0' + t.requirementId === r.key);
        const actual = CHANGED.includes(r.key);
        keys(t, ['feature', 'specPath', 'requirementId', 'requiredArtifacts', 'convergenceDisposition'], 'downstream target');
        assert(t.specPath === r.spec.slice(0, -8), 'spec alias');
        const before = section(text(root, base, r.spec), r.selector.heading).value, after = section(text(root, head, r.spec), r.selector.heading).value;
        if (actual) {
            const review = grant.requirements.find(x => x.feature + '\0' + x.requirementId === r.key), c = Object.values(CONTRACTS).find(c => c.feature === r.feature);
            assert(
                t.convergenceDisposition === 'CHANGED' &&
                sameSet(r.compatibilityArtifacts, [c.path]) &&
                sameSet(t.requiredArtifacts, r.compatibilityArtifacts),
                'real change relabeled or artifact substituted'
            );
            assert(
                before !== after &&
                digest(before) === review.beforeRequirementSha256 &&
                digest(after) === review.afterRequirementSha256,
                'real requirement not converged/reviewed'
            );
            assert(
                object(root, base, r.spec) === review.beforeSpecBlob &&
                object(root, head, r.spec) === review.afterSpecBlob,
                'Spec Freeze/review source mismatch'
            );
            assert(object(root, head, c.path) === grant.contractBlobs[c.path], 'unreviewed normative contract');
        }
        else {
            assert(
                t.convergenceDisposition === 'VERIFIED_COMPATIBLE' &&
                sameSet(t.requiredArtifacts, r.artifacts) &&
                before === after,
                'compatible requirement actually changed or reclassified'
            );
            const operations = STABLE_OPERATIONS[r.key].map(id => {
                const hits = Object.entries(api.paths).flatMap(([path, methods]) => Object.entries(methods).filter(([, op]) => op?.operationId === id).map(([method]) => ({
                    method, path, operationId: id, contractBlob: object(root, head, OPENAPI)
                })));
                assert(hits.length === 1, 'missing/aliased compatible operation ' + id);
                return hits[0];
            });
            stable[r.key] = {
                requirementSha256: digest(before), operations, verified: true
            };
        }
    }
    return stable;
}

export function evaluate(root, input, makeEvidence = false) {
    keys(input, ['base', 'head', 'impact'], 'request');
    const base = commit(root, input.base), head = commit(root, input.head);
    assert(git(root, 'merge-base', base, head) === base, 'base not ancestor');
    const policy = validatePolicy(json(root, base, POLICY));
    const oldDoc = object(root, base, DOC), newDoc = object(root, head, DOC);
    const grants = policy.transitions.filter(t => t.previousDocBlobSha === oldDoc && t.newDocBlobSha === newDoc);
    assert(grants.length === 1, 'no separately reviewed exact Docs transition at base');
    const grant = grants[0];
    const registry = json(root, base, REGISTRY), unit = registry.documents.flatMap(d => d.units).find(u => u.id === 'AUTH-V1T-139');
    assert(
        unit?.normative &&
        unit.lifecycle === 'IMPLEMENTED' &&
        unit.selector.kind === 'MARKDOWN_SECTION_SHALLOW' &&
        unit.selector.heading === HEADING,
        'base lacks implemented finite AUTH139 topology'
    );
    const registered = unit.downstreamBindings.flatMap(b => b.requirements.map(q => ({
        key: b.feature + '\0' + q.id, feature: b.feature, id: q.id, spec: b.specPath + '/spec.md', selector: q.selector, artifacts: q.requiredArtifacts, compatibilityArtifacts: q.authorityOnlyCompatibilityArtifacts
    })));
    assert(
        sameSet(registered.map(r => r.key), TARGETS.map(t => t[0] + '\0' + t[1])) &&
        unit.downstreamBindings.length === 8,
        'base must register all thirteen/eight consumers'
    );
    for (const [feature, id, heading] of TARGETS) {
        const r = registered.find(r => r.key === feature + '\0' + id);
        assert(
            r.spec === 'specs/' + feature + '/spec.md' &&
            r.selector.kind === 'MARKDOWN_SECTION' &&
            r.selector.heading === heading &&
            sameSet(r.artifacts, [OPENAPI]) && authorityOnlyArtifactsMatch(r, feature, id),
            'topology selector/artifact alias or drift (including registered Authority-only artifacts)'
        );
    }
    assert(digest(unit.downstreamBindings) === grant.topologySha256, 'reviewed topology changed');
    const impact = input.impact;
    keys(impact, ['authorityUnitId', 'classification', 'downstream', 'convergenceMode'], 'impact');
    assert(
        impact.authorityUnitId === 'AUTH-V1T-139' &&
        impact.classification === 'AFFECTS_EXISTING_FEATURES' &&
        impact.convergenceMode === 'AUTHORITY_ONLY_COMPATIBILITY_V1',
        'wrong finite mode/unit'
    );
    const changed = git(root, '-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', base + '...' + head).split('\n').filter(Boolean);
    const manifests = changed.filter(p => /^\.specify\/authority-impacts\/[a-z0-9][a-z0-9.-]*\.json$/.test(p));
    assert(manifests.length === 1, 'exactly one canonical impact manifest required');
    const storedManifest = json(root, head, manifests[0]);
    keys(storedManifest, ['schemaVersion', 'changeId', 'status', 'authorityChanges', 'unitImpacts'], 'head impact manifest');
    assert(
        storedManifest.schemaVersion === 2 &&
        storedManifest.status === 'CONVERGED' &&
        Array.isArray(storedManifest.unitImpacts) &&
        storedManifest.unitImpacts.length === 1 &&
        canonical(storedManifest.unitImpacts[0]) === canonical(impact),
        'request differs from the unique head AUTH139 impact'
    );
    assert(
        Array.isArray(storedManifest.authorityChanges) &&
        storedManifest.authorityChanges.length === 1 &&
        storedManifest.authorityChanges[0].path === DOC &&
        storedManifest.authorityChanges[0].previousBlobSha === oldDoc &&
        storedManifest.authorityChanges[0].newBlobSha === newDoc,
        'head manifest Doc transition mismatch'
    );
    const allowed = [DOC, '.specify/authority-inputs.json', manifests[0], EVIDENCE, ...CHANGED.map(k => 'specs/' + k.split('\0')[0] + '/spec.md'), ...Object.values(CONTRACTS).map(c => c.path)];
    const expectedPaths = makeEvidence && !changed.includes(EVIDENCE) ? allowed.filter(path => path !== EVIDENCE) : allowed;
    assert(
        sameSet(changed, expectedPaths),
        'missing/extra paths: only two Specs, fixed contracts, Doc/snapshot/manifest/evidence are allowed'
    );
    const source = (ref) => git(root, 'ls-tree', '-r', ref, '--', 'apps/', 'packages/', 'db/');
    assert(source(base) === source(head), 'production/DB/generated source changed');
    assert(
        object(root, base, REGISTRY) === object(root, head, REGISTRY) &&
        object(root, base, POLICY) === object(root, head, POLICY),
        'consumer self-authorizes registry/policy'
    );
    for (const p of [HELPER, TEST])
        assert(
            object(root, base, p) === grant.reviewedTestBlobs[p] &&
            object(root, head, p) === grant.reviewedTestBlobs[p],
            'unreviewed test source or stale review'
        );
    const a = section(text(root, base, DOC), HEADING, true), b = section(text(root, head, DOC), HEADING, true);
    assert(canonical(a.outside) === canonical(b.outside), 'protected Authority outside section28.3 changed');
    for (const p of ['Docs/总产品需求.md', 'Docs/总体技术架构.md', 'Docs/V1产品需求.md'])
        assert(object(root, base, p) === object(root, head, p), 'protected product/architecture changed');
    const api = json(root, head, OPENAPI);
    for (const [method, p, id] of OPERATIONS)
        assert(api.paths[p]?.[method]?.operationId === id, 'missing/aliased existing operation ' + id);
    assert(
        Array.isArray(impact.downstream) &&
        sameSet(impact.downstream.map(t => t.feature + '\0' + t.requirementId), registered.map(r => r.key)),
        'missing/duplicate downstream'
    );
    const stable = verifyRequirementConvergence({ root, base, head, impact, registered, grant, api });
    const checks = checkContracts(root, head);
    assert(
        checks.length === 2 &&
        checks.every(c => c.phase === 'AUTHORITY_ONLY'),
        'two real normative checks required; no baseline/skip substitute'
    );
    const proof = {
        schemaVersion: 1, base, authorityUnitId: 'AUTH-V1T-139', previousDocBlobSha: oldDoc, newDocBlobSha: newDoc, topologySha256: grant.topologySha256, productionTreeSha256: digest(source(base)), openapiBlob: object(root, head, OPENAPI), operations: OPERATIONS.map(x => x[2]), compatibleRequirements: stable, reviewedTestBlobs: grant.reviewedTestBlobs, contractBlobs: grant.contractBlobs, normativeChecks: checks.map(c => c.kind)
    };
    if (makeEvidence)
        return proof;
    assert(canonical(json(root, head, EVIDENCE)) === canonical(proof), 'stale/forged compatibility evidence');
    return {
        mode: 'AUTHORITY_ONLY_COMPATIBILITY_V1', changedRequirements: 2, verifiedCompatibleRequirements: 11, normativeChecks: 2, productionChanged: false, transition: grant.id
    };
}
if (process.argv.includes('--policy')) {
    try {
        const request = JSON.parse(fs.readFileSync(0, 'utf8'));
        keys(request, ['base', 'policy'], 'admission request');
        const policy = validateAdmission(process.cwd(), request.base, request.policy);
        console.log(JSON.stringify({
            ok: true, transitions: policy.transitions.length
        }));
    }
    catch (e) {
        console.log(JSON.stringify({
            ok: false, error: e.message
        }));
        process.exitCode = 1;
    }
}
else if (process.argv.includes('--contracts')) {
    try {
        console.log(JSON.stringify({
            checks: checkContracts(process.cwd())
        }));
    }
    catch (e) {
        console.error(e.message);
        process.exitCode = 1;
    }
}
else if (process.argv.includes('--evidence')) {
    try {
        console.log(JSON.stringify(evaluate(process.cwd(), JSON.parse(fs.readFileSync(0, 'utf8')), true)));
    }
    catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
else if (process.argv.includes('--request') || !process.argv[1]) {
    try {
        console.log(JSON.stringify({
            ok: true, result: evaluate(process.cwd(), JSON.parse(fs.readFileSync(0, 'utf8')))
        }));
    }
    catch (e) {
        console.log(JSON.stringify({
            ok: false, error: e.message
        }));
        process.exitCode = 1;
    }
}
