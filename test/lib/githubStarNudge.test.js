const assert = require("node:assert/strict");
const test = require("node:test");

const load = () =>
  import("../../src/lib/githubStarNudge.ts").then((m) => (m.githubStarNudge ? m : m.default));

test("local dictation is asked after 10 dictations, everyone else after 50", async () => {
  const { githubStarNudge } = await load();

  assert.equal(githubStarNudge(9, true), null);
  assert.equal(githubStarNudge(10, true), "local");
  assert.equal(githubStarNudge(49, false), null);
  assert.equal(githubStarNudge(50, false), "general");
  assert.equal(githubStarNudge(500, true), "local");
});

test("the sidebar never shows the Pro upgrade card", async () => {
  const { sidebarCards } = await load();
  const base = { upsell: "show", upgradeDismissed: false, limitReached: false };

  assert.deepEqual(sidebarCards({ ...base, nudge: "local" }), { star: true, upgrade: false });
  assert.deepEqual(sidebarCards({ ...base, nudge: "general" }), { star: true, upgrade: false });
  assert.deepEqual(sidebarCards({ ...base, nudge: "general", upgradeDismissed: true }), {
    star: true,
    upgrade: false,
  });
  assert.deepEqual(sidebarCards({ ...base, nudge: "general", upsell: "hide" }), {
    star: true,
    upgrade: false,
  });
  assert.deepEqual(sidebarCards({ ...base, nudge: "general", upsell: "unknown" }), {
    star: true,
    upgrade: false,
  });
  for (const nudge of ["local", "general"]) {
    assert.deepEqual(sidebarCards({ ...base, nudge, limitReached: true }), {
      star: false,
      upgrade: false,
    });
  }
  assert.deepEqual(sidebarCards({ ...base, nudge: null }), { star: false, upgrade: false });
});
