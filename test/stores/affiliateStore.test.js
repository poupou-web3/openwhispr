const test = require("node:test");
const assert = require("node:assert/strict");

test("affiliate store is a disabled zero-network stub", async () => {
  const mod = await import("../../src/stores/affiliateStore.ts");
  const {
    useAffiliateStore,
    startAffiliateAttribution,
    prepareAffiliateCheckout,
    submitAffiliateLink,
    clearAffiliateLink,
    refresh,
  } = mod.default || mod;

  const stop = startAffiliateAttribution();
  assert.equal(typeof stop, "function");
  stop();

  assert.equal(useAffiliateStore.getState().enabled, false);
  assert.equal(useAffiliateStore.getState().link, "");
  assert.equal(useAffiliateStore.getState().saved, false);
  assert.equal(useAffiliateStore.getState().clickId, null);
  assert.equal(await prepareAffiliateCheckout(), true);
  assert.equal(await submitAffiliateLink("https://try.openwhispr.com/alice"), false);
  await refresh();
  await clearAffiliateLink();
  assert.equal(useAffiliateStore.getState().enabled, false);
});
