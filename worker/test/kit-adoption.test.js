import assert from "node:assert/strict";
import test from "node:test";

import worker from "../src/index.js";

// Pins the behaviour this Worker must keep producing from the shared
// worker-meta-kit modules. It held before the Worker moved onto the kit.

const env = { ALLOWED_ORIGINS: "https://atlas-systems.uk,http://localhost:8788" };
const preflight = (origin) =>
  worker.fetch(
    new Request("https://api.atlas-systems.uk/specular", {
      method: "OPTIONS",
      headers: origin ? { origin } : {},
    }),
    env,
    {},
  );

test("an allowlisted origin gets the full CORS grant", async () => {
  const res = await preflight("https://atlas-systems.uk");
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "https://atlas-systems.uk");
  assert.equal(res.headers.get("access-control-allow-methods"), "GET, POST, DELETE, OPTIONS");
  assert.equal(res.headers.get("access-control-allow-headers"), "authorization, content-type");
  assert.equal(res.headers.get("access-control-max-age"), "86400");
  assert.equal(res.headers.get("vary"), "origin");
});

test("other origins, null and no origin get Vary only", async () => {
  for (const origin of ["https://evil.example", "null", undefined]) {
    const res = await preflight(origin);
    assert.equal(res.status, 204);
    for (const h of [
      "access-control-allow-origin",
      "access-control-allow-methods",
      "access-control-allow-headers",
      "access-control-max-age",
    ]) {
      assert.equal(res.headers.get(h), null, `${origin}: ${h}`);
    }
    assert.equal(res.headers.get("vary"), "origin");
  }
});

test("/specular/_meta response is unchanged", async () => {
  const res = await worker.fetch(new Request("https://api.atlas-systems.uk/specular/_meta"), env, {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "public, max-age=60");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal((await res.json()).name, "specular-edge");
});
