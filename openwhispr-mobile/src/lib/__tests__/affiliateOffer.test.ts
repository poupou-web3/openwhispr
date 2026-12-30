import { loadAffiliateOffer, validAffiliateOffer } from '../affiliateOffer';

describe('offline affiliate offer stub', () => {
  it('rejects every affiliate offer and performs no lookup', async () => {
    expect(
      validAffiliateOffer(
        {
          productId: 'pro.monthly',
          offerId: 'offer-1',
          price: '$7.99',
        },
        'USA',
      ),
    ).toBe(false);
    await expect(loadAffiliateOffer('demo')).resolves.toBeNull();
  });
});
