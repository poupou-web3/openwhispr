import { renderHook } from '@testing-library/react-native';

const mockContinueAsGuest = jest.fn();
type MockAuthState = {
  isInitialized: boolean;
  user: { id: string } | null;
  isGuest: boolean;
  continueAsGuest: jest.Mock;
};
let mockAuthState: MockAuthState = {
  isInitialized: true,
  user: null,
  isGuest: false,
  continueAsGuest: mockContinueAsGuest,
};
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: (selector: (state: MockAuthState) => unknown) => selector(mockAuthState),
}));

type MockOnboardingState = { hydrated: boolean; finished: boolean; currentStep: string };
let mockOnboardingState: MockOnboardingState = {
  hydrated: true,
  finished: false,
  currentStep: 'welcome',
};
jest.mock('@/store/useOnboardingStore', () => ({
  useOnboardingStore: (selector: (state: MockOnboardingState) => unknown) =>
    selector(mockOnboardingState),
}));

let mockHasRealAccountHistory = false;
jest.mock('@/sync/syncIdentity', () => ({
  hasRealAccountHistory: () => mockHasRealAccountHistory,
}));
jest.mock('@/utils/onboarding', () => ({ FIRST_ONBOARDING_STEP: 'welcome' }));

import { useAnonymousOnboardingSession } from '../useAnonymousOnboardingSession';

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthState = {
    isInitialized: true,
    user: null,
    isGuest: false,
    continueAsGuest: mockContinueAsGuest,
  };
  mockOnboardingState = { hydrated: true, finished: false, currentStep: 'microphone' };
  mockHasRealAccountHistory = false;
});

describe('useAnonymousOnboardingSession (offline fork)', () => {
  it('enters local guest mode once onboarding moves past welcome with no user', () => {
    renderHook(() => useAnonymousOnboardingSession());
    expect(mockContinueAsGuest).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a device that already finished onboarding, is a guest, or is on welcome', () => {
    mockOnboardingState = { hydrated: true, finished: true, currentStep: 'welcome' };
    renderHook(() => useAnonymousOnboardingSession());
    mockOnboardingState = { hydrated: true, finished: false, currentStep: 'welcome' };
    renderHook(() => useAnonymousOnboardingSession());
    mockOnboardingState = { hydrated: true, finished: false, currentStep: 'microphone' };
    mockAuthState = { ...mockAuthState, isGuest: true };
    renderHook(() => useAnonymousOnboardingSession());
    expect(mockContinueAsGuest).not.toHaveBeenCalled();
  });

  it('holds off on a device with a real account history or before hydration', () => {
    mockHasRealAccountHistory = true;
    renderHook(() => useAnonymousOnboardingSession());
    mockHasRealAccountHistory = false;
    mockOnboardingState = { hydrated: false, finished: false, currentStep: 'microphone' };
    renderHook(() => useAnonymousOnboardingSession());
    expect(mockContinueAsGuest).not.toHaveBeenCalled();
  });
});
