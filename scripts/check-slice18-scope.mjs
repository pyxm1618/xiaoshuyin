#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const freeze = "a6b34a5c08ca370e9897c368ca53a565131a3834";
const specRoot = "specs/018-professional-retrieval-gold-dataset";
const planning = new Set(["spec", "plan", "checklist", "tasks"].map((name) => specRoot + "/" + name + ".md"));
const contracts = "packages/contracts/src/professional-retrieval-gold.ts";
const reader = "scripts/validate-professional-retrieval-gold";
const binding = ".specify/change-bindings/018-remaining-gold-technical-mechanisms.json";
const implementation = new Set([
  contracts, reader + ".mjs", reader + ".d.mts", "scripts/check-slice18-scope.mjs", binding,
  "tests/eval/professional-retrieval-gold-fixtures.ts",
  "tests/evidence/professional-retrieval-gold-technical.json",
  ...["contract", "validator", "lifecycle", "privacy", "reference", "scope", "consumer"]
    .map((area) => "tests/eval/professional-retrieval-gold-" + area + ".test.ts"),
]);
const permittedImports = new Map([
  [contracts, new Set(["node:crypto", "zod"])],
  [reader + ".mjs", new Set(["node:child_process", "node:crypto", "node:fs", "node:path", "node:url",
    "../" + contracts])],
  [reader + ".d.mts", new Set(["../" + contracts])],
  ["scripts/check-slice18-scope.mjs", new Set(["node:child_process", "node:path", "node:url", "typescript"])],
]);

export function checkSlice18Scope(repo, base, head, planningHead = freeze) {
  const git = (...args) => execFileSync("git", ["--no-replace-objects", "-C", repo, ...args],
    { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
  for (const oid of [base, head, planningHead]) {
    if (!/^[0-9a-f]{40}$/.test(oid) || git("cat-file", "-t", oid).trim() !== "commit") {
      throw new Error("INVALID_SCOPE_COMMIT");
    }
  }
  git("merge-base", "--is-ancestor", base, head);
  git("merge-base", "--is-ancestor", planningHead, head);
  const changed = new Set();
  const records = git("diff", "--no-ext-diff", "--name-status", "-z", "-M", base, head).split("\0");
  for (let i = 0; i < records.length - 1;) {
    const status = records[i++];
    const paths = [records[i++]];
    if (/^[RC]/.test(status)) paths.push(records[i++]);
    if (!/^[AM]$/.test(status) || paths.some((path) => !implementation.has(path) && !planning.has(path))) {
      throw new Error("OUT_OF_SCOPE_CHANGE");
    }
    for (const path of paths) changed.add(path);
  }
  for (const path of planning) {
    if (git("rev-parse", planningHead + ":" + path) !== git("rev-parse", head + ":" + path)) {
      throw new Error("FROZEN_PLANNING_CHANGED");
    }
  }
  for (const path of implementation) {
    if (!changed.has(path)) throw new Error("IMPLEMENTATION_PATH_MISSING");
    const entry = git("ls-tree", "--full-tree", head, "--", path);
    if (!/^100(?:644|755) blob /.test(entry)) throw new Error("IMPLEMENTATION_PATH_NOT_REGULAR");
  }

  const exactBinding = JSON.parse(git("show", head + ":" + binding));
  const ownerRegistry = JSON.parse(git("show", base + ":.specify/implementation-ownership.json"));
  const owners = Object.values(ownerRegistry).filter(Array.isArray).flat().filter((owner) =>
    owner.match?.kind === "EXACT" && owner.match.path === contracts);
  const feature = "018-professional-retrieval-gold-dataset";
  if (owners.length !== 1 || owners[0].ownership?.kind !== "FEATURE" ||
      JSON.stringify(owners[0].ownership.features) !== JSON.stringify([feature]) ||
      exactBinding.schemaVersion !== 2 || exactBinding.changeId !== "018-remaining-gold-technical-mechanisms" ||
      exactBinding.classification !== "FEATURE_IMPLEMENTATION" ||
      JSON.stringify(exactBinding.featureBindings) !== JSON.stringify([
        { feature, specPath: specRoot, implementationPaths: [contracts] },
      ])) throw new Error("INVALID_EXACT_OWNERSHIP_BINDING");

  for (const [path, allowed] of permittedImports) {
    const source = ts.createSourceFile(path, git("show", head + ":" + path), ts.ScriptTarget.Latest, true);
    const visit = (node) => {
      const module = (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier;
      if (module && (!ts.isStringLiteral(module) || !allowed.has(module.text))) throw new Error("UNAPPROVED_DEPENDENCY");
      if (ts.isImportEqualsDeclaration(node) || (ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
           (ts.isIdentifier(node.expression) && ["require", "fetch", "eval", "Function"].includes(node.expression.text))))) {
        throw new Error("UNAPPROVED_RUNTIME_ENTRY");
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...changed].sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 4) throw new Error("EXPECTED_BASE_AND_HEAD");
    const paths = checkSlice18Scope(process.cwd(), process.argv[2], process.argv[3]);
    process.stdout.write(JSON.stringify({ status: "PASS", paths }) + "\n");
  } catch (error) {
    process.stderr.write("Slice 18 scope failed: " + error.message + "\n");
    process.exitCode = 1;
  }
}
