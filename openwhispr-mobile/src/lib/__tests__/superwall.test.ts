import {
  CREATOR_CODE_PAYWALL_PLACEMENT,
  SUPERWALL_PLACEMENTS,
  buildSuperwallAttributes,
  buildSuperwallSubscriptionStatus,
  buildUsageGateParams,
  getSuperwallAppInfo,
  isTransactionalSuperwallPlacement,
  resolveSuperwallPlacementName,
  serializeSuperwallSubscriptionStatus,
} from '@/lib/superwall';
import type { UsageInfo } from '@/data/remote/usageApi';

const baseUsage: UsageInfo = {
  billingUserId: '00000000-0000-4000-8000-000000000001',
  wordsUsed: 750,
  wordsRemaining: 250,
  limit: 1000,
  plan: 'free',
  status: 'active',
  isSubscribed: false,
  isTrial: false,
  trialDaysLeft: null,
  currentPeriodEnd: null,
  billingInterval: null,
  resetAt: '2026-06-30T00:00:00.000Z',
};

describe('offline Superwall stub', () => {
  it('keeps entitlements inactive, attributes empty, and placements non-transactional', () => {
    expect(buildSuperwallSubscriptionStatus(baseUsage)).toEqual({ status: 'INACTIVE' });
    expect(serializeSuperwallSubscriptionStatus({ status: 'INACTIVE' })).toBe(
      JSON.stringify({ status: 'INACTIVE' }),
    );
    expect(buildSuperwallAttributes({ usage: baseUsage, activeMode: 'private' })).toEqual({});
    expect(buildUsageGateParams(baseUsage)).toEqual({});
    expect(isTransactionalSuperwallPlacement(SUPERWALL_PLACEMENTS.accountBillingOpen)).toBe(false);
    expect(resolveSuperwallPlacementName(SUPERWALL_PLACEMENTS.onboardingPaywall, true)).toBe(
      SUPERWALL_PLACEMENTS.onboardingPaywall,
    );
    expect(CREATOR_CODE_PAYWALL_PLACEMENT).toBe('creator_code_paywall');
    expect(getSuperwallAppInfo()).toEqual({ appEnvironment: 'offline', appVersion: '0.0.0' });
  });
});
