import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The production job is allowed to start only for the explicit publish step.
// Expectations below are the current workflow, not a second copy of its if.

const DEV_PUSH_IS_ALLOWED = true;
const DISPATCH_OFF_MAIN_IS_ALLOWED = true;

const source = readFileSync(
  new URL("../.github/workflows/deploy.yml", import.meta.url),
  "utf8",
);

const GATE_REF = "d1b1b308301c1413788a201bbcc128e117495f8d";

const CONDITIONS = {
  "github.event_name == 'workflow_dispatch' || github.ref_name != 'main'": (event, ref) =>
    event === "workflow_dispatch" || ref !== "main",
  "github.event_name == 'workflow_dispatch'": (event) => event === "workflow_dispatch",
  "github.event_name == 'workflow_dispatch' && github.ref_name == 'main'": (event, ref) =>
    event === "workflow_dispatch" && ref === "main",
  "github.event_name == 'push' || github.ref_name == 'main'": (event, ref) =>
    event === "push" || ref === "main",
  "always() && (github.event_name == 'workflow_dispatch' || github.ref_name != 'main') && (needs.checks-passed.result == 'success' || (needs.checks-passed.result == 'skipped' && github.ref_name != 'main'))":
    (event, ref) => event === "workflow_dispatch" || ref !== "main",
};

function normalize(value) {
  return value.replace(/\s+/g, " ").trim().replaceAll('"', "'");
}

function jobBlock(text, name) {
  const jobsAt = text.indexOf("\njobs:\n");
  if (jobsAt < 0) {
    return "";
  }
  const jobs = text.slice(jobsAt);
  const start = jobs.search(new RegExp("\\n  " + name + ":\\n"));
  if (start < 0) {
    return "";
  }
  const rest = jobs.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[A-Za-z0-9-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function conditionOf(block) {
  const match = block.match(/\n {4}if: \$\{\{([^}]+)\}\}/);
  if (!match) {
    return "";
  }
  return normalize(match[1]);
}

function starts(text, event, ref) {
  const jobsAt = text.indexOf("\njobs:\n");
  if (jobsAt < 0) {
    throw new Error("deploy workflow has no jobs block");
  }
  const trigger = text.slice(0, jobsAt);
  if (!new RegExp("^ {2}" + event + ":", "m").test(trigger)) {
    return false;
  }
  if (event === "push") {
    const start = trigger.search(/^ {2}push:/m);
    const rest = trigger.slice(start);
    const boundary = rest.slice(1).search(/\n {2}[a-z]/);
    const block = boundary < 0 ? rest : rest.slice(0, boundary + 1);
    const bracket = block.match(/branches:\s*\[([^\]]+)\]/);
    if (!bracket) {
      throw new Error("push trigger has no branch list");
    }
    const names = bracket[1].split(",").map((name) => name.trim().replace(/['"]/g, ""));
    if (!names.includes(ref)) {
      return false;
    }
  }
  const deploy = jobBlock(text, "deploy");
  if (!deploy) {
    throw new Error("deploy workflow has no deploy job");
  }
  const condition = conditionOf(deploy);
  if (!condition) {
    return true;
  }
  const rule = CONDITIONS[condition];
  if (!rule) {
    throw new Error(`unrecognised publish condition: ${condition}`);
  }
  return rule(event, ref);
}

function explicitPublishAllowed(text) {
  const gate = jobBlock(text, "checks-passed");
  const deploy = jobBlock(text, "deploy");
  if (!gate || !deploy) {
    return false;
  }
  if (!gate.includes("ref: " + GATE_REF) || !gate.includes("require_publish_checks.py")) {
    return false;
  }
  if (!gate.includes('ATLAS_PUBLISH_WAIT_SECONDS: "1800"')) {
    return false;
  }
  if (!/^ {4}timeout-minutes: 35$/m.test(gate)) {
    return false;
  }
  if (!gate.includes("steps.decide.outputs.decision != 'publish'")) {
    return false;
  }
  const gateRule = CONDITIONS[conditionOf(gate)];
  if (!gateRule || !gateRule("workflow_dispatch", "main")) {
    return false;
  }
  if (gateRule("push", "main") || gateRule("push", "dev") || gateRule("workflow_dispatch", "dev")) {
    return false;
  }
  if (deploy.includes("ATLAS_PUBLISH_WAIT_SECONDS")) {
    return false;
  }
  if (!deploy.includes("needs: [checks-passed]")) {
    return false;
  }
  if (!deploy.includes("deploy-worker.yml@" + GATE_REF)) {
    return false;
  }
  if (!deploy.includes("caller_event: ${{ github.event_name }}")) {
    return false;
  }
  const deployIf = conditionOf(deploy);
  if (
    !deployIf.includes("needs.checks-passed.result == 'success'") ||
    !deployIf.includes("needs.checks-passed.result == 'skipped' && github.ref_name != 'main'")
  ) {
    return false;
  }
  return starts(text, "workflow_dispatch", "main") && !starts(text, "push", "main");
}

function usesPublishGate(text) {
  return (
    text.includes("require_publish_checks.py") ||
    text.includes("/.github/workflows/deploy-worker.yml@") ||
    text.includes("/.github/workflows/validate-static.yml@")
  );
}

test("a valid production publish is allowed", () => {
  assert.equal(starts(source, "workflow_dispatch", "main"), true);
  assert.equal(usesPublishGate(source), true);
  assert.equal(explicitPublishAllowed(source), true);
});

test("an invalid explicit publish is refused", () => {
  const invalid = [
    source.replaceAll(GATE_REF, "c129326d68fcec0481eb475c4b101d6a3ffe7eb7"),
    source.replace('ATLAS_PUBLISH_WAIT_SECONDS: "1800"', 'ATLAS_PUBLISH_WAIT_SECONDS: "10"'),
    source.replace("timeout-minutes: 35", "timeout-minutes: 10"),
    source.replace(
      "if: ${{ github.event_name == 'workflow_dispatch' && github.ref_name == 'main' }}",
      "if: ${{ github.event_name == 'push' || github.ref_name == 'main' }}",
    ),
  ];
  for (const text of invalid) {
    assert.equal(explicitPublishAllowed(text), false);
  }
  assert.equal(starts(source, "push", "main"), false);
});

test("a push to main is refused", () => {
  assert.equal(starts(source, "push", "main"), false);
});

test("any other main event is refused", () => {
  for (const event of ["pull_request", "workflow_run", "schedule"]) {
    assert.equal(starts(source, event, "main"), false, event);
  }
});

test("a dev push still publishes dev", () => {
  assert.equal(starts(source, "push", "dev"), DEV_PUSH_IS_ALLOWED);
});

test("a dispatch off main still starts the deploy job", () => {
  assert.equal(starts(source, "workflow_dispatch", "dev"), DISPATCH_OFF_MAIN_IS_ALLOWED);
});

test("a push-to-main workflow is detected", () => {
  const invalid = [
    "on:",
    "  push:",
    "    branches: [main]",
    "jobs:",
    "  deploy:",
    "    uses: AtlasReaper311/atlas-infra/.github/workflows/deploy-worker.yml@example",
    "",
  ].join("\n");
  assert.equal(starts(invalid, "push", "main"), true);
  assert.equal(starts(source, "push", "main"), false);
});
