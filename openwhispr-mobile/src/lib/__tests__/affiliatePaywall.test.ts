import {
  createAffiliatePaywallSession,
  formatAffiliateOffer,
} from '../affiliatePaywall';

describe('offline affiliate paywall stub', () => {
  it('returns empty display params and fails closed on callbacks', async () => {
    expect(formatAffiliateOffer({ productId: 'pro.monthly', offerId: 'offer-1' })).toEqual({});
    const session = createAffiliatePaywallSession();
    await expect(session.handleCustomCallback()).resolves.toEqual({ status: 'failure' });
    expect(() => session.dispose()).not.toThrow();
  });
});
