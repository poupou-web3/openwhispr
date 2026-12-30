import { createContext, useContext } from 'react';
import type { AffiliateOffer } from '@/lib/affiliateOffer';
import type { SuperwallPlacement } from '@/lib/superwall';

export type SuperwallPurchaseCompletion = 'purchased' | 'restored';

export type RegisterSuperwallGateOptions = {
  placement: SuperwallPlacement;
  feature?: () => void;
  params?: Record<string, string | number | boolean | null>;
  signal?: AbortSignal;
  creatorOffer?: AffiliateOffer;
  requiresAccount?: boolean;
  onPresent?: () => void;
  onAccessGrantedWithoutPurchase?: () => void;
  onPurchaseComplete?: (status: SuperwallPurchaseCompletion) => void;
  onComplete?: (status: SuperwallPurchaseCompletion) => void;
  onDismiss?: () => void;
};

type SuperwallGateContextValue = {
  isAvailable: boolean;
  isConfigured: boolean;
  isPresenting: boolean;
  requiresIdentity: boolean;
  state: { status: string };
  register: (options: RegisterSuperwallGateOptions) => Promise<boolean>;
  registerPlacement: (options: RegisterSuperwallGateOptions) => Promise<void>;
  dismiss: () => Promise<void>;
};

export const SuperwallGateContext = createContext<SuperwallGateContextValue>({
  isAvailable: false,
  isConfigured: false,
  isPresenting: false,
  requiresIdentity: false,
  state: { status: 'hidden' },
  register: async (options) => {
    options.feature?.();
    return Boolean(options.feature);
  },
  registerPlacement: async (options) => {
    options.feature?.();
  },
  dismiss: async () => {},
});

export function useSuperwallGate(): SuperwallGateContextValue {
  return useContext(SuperwallGateContext);
}
