import { isUsageAnalyticsAllowed } from '../usageAnalytics';

describe('isUsageAnalyticsAllowed (offline fork)', () => {
  it('returns false unconditionally regardless of config', () => {
    expect(isUsageAnalyticsAllowed(null)).toBe(false);
    expect(isUsageAnalyticsAllowed({ defaultMode: 'private', usageAnalyticsEnabled: true })).toBe(
      false,
    );
    expect(isUsageAnalyticsAllowed({ defaultMode: 'cloud', usageAnalyticsEnabled: true })).toBe(
      false,
    );
    expect(isUsageAnalyticsAllowed({ defaultMode: 'cloud', usageAnalyticsEnabled: false })).toBe(
      false,
    );
  });
});
