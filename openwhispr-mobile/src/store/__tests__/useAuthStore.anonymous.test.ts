const mockSignInAnonymously = jest.fn();

jest.mock('@/lib/authClient', () => ({
  getStoredSession: jest.fn(),
  clearSession: jest.fn(),
  signInWithEmail: jest.fn(),
  signUpWithEmail: jest.fn(),
  signOut: jest.fn(),
  signInWithGoogle: jest.fn(),
  signInWithApple: jest.fn(),
  signInWithMicrosoft: jest.fn(),
  signInAnonymously: (...args: unknown[]) => mockSignInAnonymously(...args),
  deleteAccount: jest.fn(),
  getSession: jest.fn(),
  initAuthenticatedUser: jest.fn(),
}));
jest.mock('@/lib/sentry', () => ({
  Sentry: {
    captureMessage: jest.fn(),
    captureException: jest.fn(),
  },
}));
jest.mock('@/store/useUsageStore', () => ({
  useUsageStore: { getState: () => ({ reset: jest.fn(), load: jest.fn() }) },
}));
jest.mock('@/services/agent/AgentComposerService', () => ({ clearAllSessions: jest.fn() }));
jest.mock('@/lib/chat/chatHistory', () => ({
  clearChatHistory: jest.fn(),
  stopChatTurn: jest.fn(),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn().mockResolvedValue(undefined),
  deleteItemAsync: jest.fn().mockResolvedValue(undefined),
}));

import * as SecureStore from 'expo-secure-store';
import { useAuthStore } from '@/store/useAuthStore';

beforeEach(() => {
  jest.clearAllMocks();
  useAuthStore.setState({
    user: null,
    sessionCookie: null,
    isGuest: false,
    isInitialized: true,
    isLoading: false,
    error: null,
  });
});

describe('useAuthStore.ensureAnonymousSession (offline fork)', () => {
  it('enters local guest mode without ever creating a server-side anonymous account', async () => {
    await useAuthStore.getState().ensureAnonymousSession();

    expect(mockSignInAnonymously).not.toHaveBeenCalled();
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith('openwhispr_guest_session', 'true');
    expect(useAuthStore.getState()).toMatchObject({
      user: null,
      sessionCookie: null,
      isGuest: true,
      error: null,
    });
  });

  it('leaves an existing guest or signed-in user untouched', async () => {
    useAuthStore.setState({ isGuest: true });
    await useAuthStore.getState().ensureAnonymousSession();
    expect(mockSignInAnonymously).not.toHaveBeenCalled();
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  });

  it('defaults fresh installs to guest mode without calling getSession()', async () => {
    await useAuthStore.getState().initialize();
    expect(useAuthStore.getState()).toMatchObject({
      user: null,
      sessionCookie: null,
      isGuest: true,
      isInitialized: true,
      isLoading: false,
    });
  });
});
