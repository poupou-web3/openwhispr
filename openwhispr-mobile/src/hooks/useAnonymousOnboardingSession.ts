import { useEffect } from 'react';
import { useAuthStore } from '@/store/useAuthStore';
import { useOnboardingStore } from '@/store/useOnboardingStore';
import { hasRealAccountHistory } from '@/sync/syncIdentity';
import { FIRST_ONBOARDING_STEP } from '@/utils/onboarding';

/**
 * Offline-first onboarding: never mints a server-side anonymous account.
 * Enters local guest mode once onboarding moves past the welcome screen.
 */
export function useAnonymousOnboardingSession(): void {
  const continueAsGuest = useAuthStore((state) => state.continueAsGuest);
  const isInitialized = useAuthStore((state) => state.isInitialized);
  const user = useAuthStore((state) => state.user);
  const isGuest = useAuthStore((state) => state.isGuest);
  const onboardingHydrated = useOnboardingStore((state) => state.hydrated);
  const onboardingFinished = useOnboardingStore((state) => state.finished);
  const currentStep = useOnboardingStore((state) => state.currentStep);

  useEffect(() => {
    if (!isInitialized || !onboardingHydrated || onboardingFinished || user || isGuest) return;
    if (currentStep === FIRST_ONBOARDING_STEP) return;
    if (hasRealAccountHistory()) return;
    void continueAsGuest();
  }, [
    continueAsGuest,
    currentStep,
    isGuest,
    isInitialized,
    onboardingHydrated,
    onboardingFinished,
    user,
  ]);
}
