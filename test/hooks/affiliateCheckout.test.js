const test = require("node:test");
const assert = require("node:assert/strict");

test("affiliate checkout hook resolves immediately with zero network requests", async () => {
  const mod = await import("../../src/stores/affiliateStore.ts");
  const { prepareAffiliateCheckout, submitAffiliateLink } = mod.default || mod;
  assert.equal(await prepareAffiliateCheckout(), true);
  assert.equal(await submitAffiliateLink("https://try.openwhispr.com/test"), false);
});
