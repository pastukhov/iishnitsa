import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

const workflow = (name: string) =>
  parse(
    readFileSync(
      resolve(__dirname, "../../../.github/workflows", name + ".yml"),
      "utf8",
    ),
  );

it("has one automatic route from main to tag to APK and keeps cleanup", () => {
  const post = workflow("pr-checks").jobs["post-merge"];
  const release = workflow("release");
  const apk = workflow("apk-build");
  expect(release.on.push.branches).toEqual(["main"]);
  expect(release.jobs.release.if).toBe("github.ref == 'refs/heads/main'");
  expect(apk.on.push.tags).toEqual(["v*"]);
  expect(apk.on).toHaveProperty("workflow_dispatch");
  expect(JSON.stringify(post)).toContain("deleteRef");
  expect(JSON.stringify(release.jobs.release.steps)).toContain(
    "git push origin",
  );
  for (const job of [post, release.jobs.release]) {
    expect(JSON.stringify(job)).not.toContain("createWorkflowDispatch");
    expect(job.permissions).not.toHaveProperty("actions");
  }
});

it("checks existing tags before calculating a new version and gates the push", () => {
  const steps = workflow("release").jobs.release.steps;
  const compute = steps.find((s: { id?: string }) => s.id === "version");
  expect(compute.run).toContain("git tag --points-at HEAD");
  expect(compute.run.indexOf("exit 0")).toBeGreaterThan(
    compute.run.indexOf("git tag --points-at HEAD"),
  );
  expect(compute.run.indexOf("exit 0")).toBeLessThan(
    compute.run.indexOf("LAST_TAG="),
  );
  expect(
    steps.find((s: { run?: string }) => s.run?.includes("git push origin")).if,
  ).toContain("steps.version.outputs.tag != ''");
});
