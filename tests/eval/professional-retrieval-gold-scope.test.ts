import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { checkSlice18Scope } from "../../scripts/check-slice18-scope.mjs";

const specRoot = "specs/018-professional-retrieval-gold-dataset";
const ownership = ".specify/implementation-ownership.json";
const contracts = "packages/contracts/src/professional-retrieval-gold.ts";
const binding = ".specify/change-bindings/018-remaining-gold-technical-mechanisms.json";

test("enforces exact additions, immutable planning and rejection of out-of-scope changes", () => {
  const repo = mkdtempSync(join(tmpdir(), "slice18-scope-"));
  try {
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
    const write = (path: string, content: string) => {
      const output = join(repo, path);
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(output, content);
    };
    const commit = () => {
      git("add", "-A");
      git("-c", "user.name=Technical", "-c", "user.email=technical@example.invalid",
        "-c", "commit.gpgsign=false", "commit", "-qm", "Scope fixture");
      return git("rev-parse", "HEAD");
    };
    git("init", "-q");
    write(ownership, readFileSync(ownership, "utf8"));
    for (const name of ["spec", "plan", "checklist", "tasks"]) write(specRoot + "/" + name + ".md", "base");
    const originalContract = "// original contract";
    write(contracts, originalContract);
    const base = commit();
    const planPath = specRoot + "/plan.md";
    const plan = readFileSync(planPath, "utf8");
    write(planPath, plan);
    const freeze = commit();
    const table = plan.split("| 精确路径 |")[1].split("\n\n")[0];
    const paths = [...table.matchAll(/^\| ([\w./-]+) \|/gm)].map((match) => match[1]).filter((path) => path.includes("/"));
    expect(paths).toHaveLength(14);
    for (const path of paths) write(path, path === binding ? readFileSync(binding, "utf8") : "// " + path);
    const accepted = commit();
    expect(checkSlice18Scope(repo, base, accepted, freeze)).toEqual([...paths, planPath].sort());

    write(contracts, 'import "node:fs";');
    expect(() => checkSlice18Scope(repo, base, commit(), freeze)).toThrow("UNAPPROVED_DEPENDENCY");
    git("checkout", "--detach", accepted);
    write(contracts, 'fetch("https://example.invalid");');
    expect(() => checkSlice18Scope(repo, base, commit(), freeze)).toThrow("UNAPPROVED_RUNTIME_ENTRY");
    git("checkout", "--detach", accepted);
    write(contracts, originalContract);
    renameSync(join(repo, contracts), join(repo, "out-of-scope.ts"));
    const renamed = commit();
    expect(git("diff", "--name-status", "-M", base, renamed)).toContain("R100\t" + contracts + "\tout-of-scope.ts");
    expect(() => checkSlice18Scope(repo, base, renamed, freeze)).toThrow("OUT_OF_SCOPE_CHANGE");
    git("checkout", "--detach", accepted);
    write(planPath, "changed");
    expect(() => checkSlice18Scope(repo, base, commit(), freeze)).toThrow("FROZEN_PLANNING_CHANGED");
    git("checkout", "--detach", accepted);
    rmSync(join(repo, contracts));
    expect(() => checkSlice18Scope(repo, base, commit(), freeze)).toThrow("OUT_OF_SCOPE_CHANGE");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
