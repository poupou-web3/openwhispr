import type { UserConfig } from '@/types';

const CONFIG_KEY = '@openwhispr:user_config';
const QUEUE_KEY = 'openwhispr_product_events';
const mockQueueDisk = new Map<string, string>();
const mockConfigDisk = new Map<string, string>();
const mockDelivered: string[] = [];

jest.mock('expo-sqlite/localStorage/install', () => ({}));
jest.mock('expo-constants', () => ({ default: { expoConfig: { version: '1.1.0' } } }));
jest.mock('@/lib/apiClient', () => ({
  BASE_URL: 'https://api.example.test',
  getClientVersionHeader: () => ({}),
}));
jest.mock('@/store/useAuthStore', () => ({
  useAuthStore: {
    getState: () => ({
      user: { id: 'account-1', isAnonymous: false },
      sessionCookie: 'session-1',
      isGuest: false,
    }),
    subscribe: () => () => undefined,
  },
}));
jest.mock('@/services/storage/StorageService', () => ({
  StorageService: {
    getConfig: async () => {
      const raw = mockConfigDisk.get(CONFIG_KEY);
      return raw ? JSON.parse(raw) : null;
    },
    saveConfig: async (config: unknown) => {
      mockConfigDisk.set(CONFIG_KEY, JSON.stringify(config));
    },
    clearConfig: async () => {
      mockConfigDisk.delete(CONFIG_KEY);
    },
  },
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string): Promise<string | null> =>
      key === CONFIG_KEY ? (mockConfigDisk.get(key) ?? null) : (mockQueueDisk.get(key) ?? null),
    setItem: async (key: string, value: string): Promise<void> => {
      if (key === CONFIG_KEY) mockConfigDisk.set(key, value);
      else mockQueueDisk.set(key, value);
    },
    removeItem: async (key: string): Promise<void> => {
      mockConfigDisk.delete(key);
      mockQueueDisk.delete(key);
    },
  },
}));
jest.mock('expo/fetch', () => ({
  fetch: async (url: string): Promise<never> => {
    mockDelivered.push(url);
    throw new Error('Network disabled in offline fork');
  },
}));

describe('useConfigStore product events (offline fork)', () => {
  beforeEach(() => {
    mockQueueDisk.clear();
    mockConfigDisk.clear();
    mockDelivered.length = 0;
  });

  it('never queues or uploads telemetry even when usageAnalyticsEnabled is true in config', async () => {
    const { useConfigStore } = require('../useConfigStore') as typeof import('../useConfigStore');
    const productEvents = require('@/lib/productEvents') as typeof import('@/lib/productEvents');

    const enabledConfig: UserConfig = {
      defaultMode: 'private',
      localModeUpgraded: true,
      noteChatSplit: true,
      notesLocalModeSplit: true,
      usageAnalyticsEnabled: true,
    };
    await useConfigStore.getState().updateConfig(enabledConfig);
    productEvents.initProductEvents();
    productEvents.recordOnboardingCompleted({
      mode: 'private',
      replay: false,
      flowVersion: 'mobile-onboarding-4',
    });
    productEvents.recordDictationCompleted({
      words: 10,
      provider: 'tinyasr',
      source: 'keyboard',
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(mockQueueDisk.get(QUEUE_KEY)).toBeUndefined();
    expect(mockDelivered).toEqual([]);
  });

  it('defaults fresh resetConfig to private mode with analytics and cloud backup off', async () => {
    const { useConfigStore } = require('../useConfigStore') as typeof import('../useConfigStore');
    await useConfigStore.getState().resetConfig();
    expect(useConfigStore.getState().config).toMatchObject({
      defaultMode: 'private',
      usageAnalyticsEnabled: false,
      cloudBackupEnabled: false,
    });
  });
});
