import AsyncStorage from '@react-native-async-storage/async-storage';
import { checkAndClaimAffiliate } from '@/lib/affiliateAttribution';
import { useAffiliateStore } from '../useAffiliateStore';

let mockAuth = {
  user: { id: 'anonymous-a', isAnonymous: false } as { id: string; isAnonymous?: boolean } | null,
  sessionCookie: 'session-a' as string | null,
  isInitialized: true,
};
let mockConfig: { usageAnalyticsEnabled?: boolean } = { usageAnalyticsEnabled: true };

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn().mockResolvedValue(null),
  setItem: jest.fn().mockResolvedValue(undefined),
  removeItem: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/lib/affiliateLink', () => ({
  getAffiliateClientConfig: () => ({ domain: 'sandbox.dub.link', publishableKey: 'dub_pk_test' }),
  AffiliateInputError: class AffiliateInputError extends Error {},
}));
jest.mock('@/lib/affiliateAttribution', () => ({
  checkAndClaimAffiliate: jest.fn(),
  AffiliateConsentError: class AffiliateConsentError extends Error {},
}));
jest.mock('@/lib/apiClient', () => ({ ApiError: class ApiError extends Error {} }));
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: { getState: () => mockAuth },
}));
jest.mock('@/store/useConfigStore', () => ({
  useConfigStore: { getState: () => ({ config: mockConfig }) },
}));

const claim = jest.mocked(checkAndClaimAffiliate);

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth = { user: { id: 'anonymous-a', isAnonymous: false }, sessionCookie: 'session-a', isInitialized: true };
  mockConfig = { usageAnalyticsEnabled: true };
  claim.mockResolvedValue(null);
  useAffiliateStore.setState({
    ownerId: 'anonymous-a',
    ownerAnonymous: false,
    link: '',
    clickId: null,
    saved: false,
    autoSubmit: false,
    inboundOfferPending: false,
    hydrated: true,
    checking: false,
    error: null,
  });
});

describe('useAffiliateStore (offline fork)', () => {
  it('ordinary continuation performs no affiliate request', async () => {
    expect(await useAffiliateStore.getState().prepare()).toBe(true);
    expect(claim).not.toHaveBeenCalled();
  });

  it('never claims or saves an affiliate link even when usageAnalyticsEnabled is true in config', async () => {
    await useAffiliateStore.getState().edit('https://sandbox.dub.link/creator');
    expect(AsyncStorage.setItem).toHaveBeenCalled();
    expect(await useAffiliateStore.getState().prepare()).toBe(false);
    expect(claim).not.toHaveBeenCalled();
    expect(useAffiliateStore.getState().saved).toBe(false);
    expect(useAffiliateStore.getState().error).toMatch(/Usage Analytics is off/i);
  });

  it('never claims when config leaves usageAnalyticsEnabled unset', async () => {
    delete mockConfig.usageAnalyticsEnabled;
    await useAffiliateStore.getState().edit('https://sandbox.dub.link/creator');
    expect(await useAffiliateStore.getState().prepare()).toBe(false);
    expect(claim).not.toHaveBeenCalled();
    expect(useAffiliateStore.getState().saved).toBe(false);
  });
});
