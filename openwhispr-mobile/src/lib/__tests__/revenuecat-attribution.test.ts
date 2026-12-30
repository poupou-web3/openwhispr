import {
  getAppsFlyerAttributionConsent,
  getAppsFlyerRevenueId,
} from '@/lib/appsflyer';
import {
  configureRevenueCat,
  identifyRevenueCatUser,
  reconcileRevenueCatPurchases,
  recordRevenueCatPurchase,
  resetRevenueCatUser,
} from '../revenuecat';

describe('offline RevenueCat attribution removal', () => {
  it('never links device or advertising IDs to RevenueCat', async () => {
    configureRevenueCat();
    expect(getAppsFlyerAttributionConsent()).toBe('revoked');
    await expect(getAppsFlyerRevenueId()).resolves.toBeNull();
    await expect(identifyRevenueCatUser('billing-a')).resolves.toBe(false);
    await expect(reconcileRevenueCatPurchases('billing-a')).resolves.toBe(false);
    await expect(recordRevenueCatPurchase('pro.monthly')).resolves.toBe(false);
    await expect(resetRevenueCatUser()).resolves.toBeUndefined();
  });
});
