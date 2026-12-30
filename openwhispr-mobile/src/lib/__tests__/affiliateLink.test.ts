import {
  AffiliateInputError,
  captureAffiliateArrival,
  consumeAffiliateArrival,
  getAffiliateClientConfig,
  isAffiliateDomainLink,
  parseAffiliateInput,
  parseAffiliateLink,
} from '../affiliateLink';

describe('offline affiliate link stub', () => {
  it('disables affiliate link parsing and arrival capture', () => {
    expect(getAffiliateClientConfig()).toBeNull();
    expect(captureAffiliateArrival('https://creators.example.com/demo')).toBe(false);
    expect(isAffiliateDomainLink('https://creators.example.com/demo')).toBe(false);
    expect(consumeAffiliateArrival()).toBeNull();
    expect(() => parseAffiliateLink('https://creators.example.com/demo', 'creators.example.com')).toThrow(
      AffiliateInputError,
    );
    expect(() => parseAffiliateInput('demo', 'creators.example.com')).toThrow(AffiliateInputError);
  });
});
