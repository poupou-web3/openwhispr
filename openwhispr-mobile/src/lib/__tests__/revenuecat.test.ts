import {
  configureRevenueCat,
  getAppStorefrontCountryCode,
  identifyRevenueCatUser,
  reconcileRevenueCatPurchases,
  recordRevenueCatPurchase,
  resetRevenueCatUser,
  showAppStoreManageSubscriptions,
} from '../revenuecat';

describe('offline RevenueCat stub', () => {
  it('keeps billing SDK operations disabled offline', async () => {
    expect(() => configureRevenueCat()).not.toThrow();
    await expect(resetRevenueCatUser()).resolves.toBeUndefined();
    await expect(identifyRevenueCatUser('user-1')).resolves.toBe(false);
    await expect(reconcileRevenueCatPurchases('user-1')).resolves.toBe(false);
    await expect(recordRevenueCatPurchase('pro.monthly')).resolves.toBe(false);
    await expect(getAppStorefrontCountryCode()).resolves.toBeNull();
    await expect(showAppStoreManageSubscriptions()).resolves.toBe(false);
  });
});
