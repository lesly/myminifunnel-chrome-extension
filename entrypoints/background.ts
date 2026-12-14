/**
 * Background service worker
 * Handles auth token storage, API calls, and sidebar toggling
 */

import { appOriginOf, DEFAULT_APP, NEW_APP, OLD_APP } from '../utils/appAddress';

// Part of the API's address, kept from the app's first host. Do not change it.
const APP_ID = '6901efa51538a92984539090';

/** The app address this account connected on. */
async function appOrigin(): Promise<string> {
  const { appOrigin: stored } = await chrome.storage.local.get(['appOrigin']);
  return appOriginOf(stored as string | undefined) || DEFAULT_APP;
}

// Cache for extension data
let cachedData: ExtensionData | null = null;
let lastFetchTime = 0;
const CACHE_DURATION = 30 * 1000; // 30 seconds

// Bumped whenever the stored token changes. A fetch that started under an older
// token must not populate the cache, or switching accounts can show the previous
// account's stats.
let tokenGeneration = 0;

interface AuthData {
  token: string;
}

interface ExtensionData {
  stats: {
    totalViews: number;
    totalLeads: number;
    conversionRate: string;
    activeFunnels: number;
  };
  funnels: Array<{
    id: string;
    name: string;
    short_code?: string;
    shortURL?: string;
    is_published: boolean;
    view_count: number;
  }>;
  recentLeads: Array<{
    id: string;
    name: string;
    email: string;
    created_date: string;
    funnel_name: string;
  }>;
  user: {
    email: string;
    name: string;
  };
}

export default defineBackground(() => {
  // Track the tab that initiated the connection flow
  let connectingFromTabId: number | null = null;

  // Handle extension icon click - toggle sidebar
  chrome.action.onClicked.addListener(async (tab) => {
    if (!tab.id || !tab.url) return;

    // Skip non-injectable pages (Chrome protected pages)
    if (
      tab.url.startsWith('chrome://') ||
      tab.url.startsWith('chrome-extension://') ||
      tab.url.startsWith('about:') ||
      tab.url.startsWith('https://chrome.google.com/') ||
      tab.url.startsWith('https://chromewebstore.google.com/')
    ) {
      return;
    }

    // Try to toggle existing sidebar, or inject and toggle
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_SIDEBAR' });
    } catch {
      // Content script not loaded - inject it first
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content-scripts/sidebar.js'],
        });
        // Small delay for script initialization, then toggle
        await new Promise(resolve => setTimeout(resolve, 100));
        await chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_SIDEBAR' });
      } catch (e) {
        console.error('[MMF] Failed to inject sidebar:', e);
      }
    }
  });

  // Listen for messages from content script and sidebar
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'AUTH_TOKEN_FOUND') {
      handleAuthToken(message.data, appOriginOf(sender.url));
      // Auto-close the ExtensionConnect tab and open sidebar on original tab
      if (sender.tab?.id && sender.tab.url?.includes('ExtensionConnect')) {
        const originalTabId = connectingFromTabId;
        connectingFromTabId = null;

        setTimeout(async () => {
          // Close the ExtensionConnect tab
          chrome.tabs.remove(sender.tab!.id!).catch(() => {});

          // Open sidebar on the original tab
          if (originalTabId) {
            try {
              // Focus the original tab
              await chrome.tabs.update(originalTabId, { active: true });
              // Inject and show sidebar
              await chrome.scripting.executeScript({
                target: { tabId: originalTabId },
                files: ['content-scripts/sidebar.js'],
              });
              await new Promise(resolve => setTimeout(resolve, 100));
              await chrome.tabs.sendMessage(originalTabId, { type: 'TOGGLE_SIDEBAR' });
            } catch (e) {
              // Tab might be closed or not injectable
            }
          }
        }, 800);
      }
      sendResponse({ success: true });
      return;
    }

    if (message.type === 'GET_EXTENSION_DATA') {
      fetchExtensionData()
        .then((data) => sendResponse({ success: true, data }))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true; // Keep channel open for async response
    }

    if (message.type === 'GET_AUTH_STATUS') {
      chrome.storage.local.get(['authToken', 'userData', 'appOrigin'], (result) => {
        sendResponse({
          isConnected: !!result.authToken,
          user: result.userData,
          appOrigin: appOriginOf(result.appOrigin as string | undefined) || DEFAULT_APP,
        });
      });
      return true;
    }

    if (message.type === 'DISCONNECT') {
      chrome.storage.local.remove(['authToken', 'appId', 'serverUrl', 'userData'], () => {
        cachedData = null;
        sendResponse({ success: true });
      });
      return true;
    }

    if (message.type === 'REFRESH_DATA') {
      cachedData = null;
      lastFetchTime = 0;
      fetchExtensionData()
        .then((data) => sendResponse({ success: true, data }))
        .catch((error) => sendResponse({ success: false, error: error.message }));
      return true;
    }

    if (message.type === 'OPEN_APP') {
      // Save the current tab so we can return to it after auth
      if (sender.tab?.id) {
        connectingFromTabId = sender.tab.id;
      }
      appOrigin().then((origin) => chrome.tabs.create({ url: `${origin}/ExtensionConnect` }));
      sendResponse({ success: true });
      return;
    }
  });
});

// Handle auth token received from content script
async function handleAuthToken(data: AuthData, origin: string | null) {
  const { token } = data;
  if (!token || !origin) return;

  const { authToken: previousToken, appOrigin: previousOrigin } = await chrome.storage.local.get(['authToken', 'appOrigin']);

  // After the switch, the old address still opens funnels, and the browser may hold an old token
  // there. Once an account has connected on the new address, only that address counts.
  if (previousOrigin === NEW_APP && origin === OLD_APP) return;

  await chrome.storage.local.set({ authToken: token, appOrigin: origin });
  await chrome.storage.local.remove(['appId', 'serverUrl']);

  // A different token means a different account. Drop anything cached under the
  // old one so we never render the previous account's data.
  if (previousToken !== token) {
    tokenGeneration++;
    cachedData = null;
    lastFetchTime = 0;
    await chrome.storage.local.remove(['userData']);
  }

  // Prefetch data for faster first load
  fetchExtensionData().catch(() => {});
}

// Fetch extension data from the app's API
async function fetchExtensionData(): Promise<ExtensionData> {
  // Check cache
  const now = Date.now();
  if (cachedData && now - lastFetchTime < CACHE_DURATION) {
    return cachedData;
  }

  // Get stored auth
  const stored = await chrome.storage.local.get(['authToken']);
  const authToken = stored.authToken as string | undefined;

  if (!authToken) {
    throw new Error('Not connected. Please open the Kindknock app first.');
  }

  const generation = tokenGeneration;
  const url = `${await appOrigin()}/api/apps/${APP_ID}/functions/getExtensionData`;

  // Call getExtensionData function
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${authToken}`,
      'X-Access-Token': authToken,
    },
    body: JSON.stringify({}),
  });

  if (!response.ok) {
    if (response.status === 401) {
      await chrome.storage.local.remove(['authToken', 'userData']);
      cachedData = null;
      lastFetchTime = 0;
      throw new Error('Session expired. Please log in to Kindknock again.');
    }
    // getExtensionData names the query that failed in a `step` field. It carries no
    // data, and it turns a bare "API error: 500" into something actionable.
    const step = await response
      .clone()
      .json()
      .then((body) => (typeof body?.step === 'string' ? body.step : null))
      .catch(() => null);
    throw new Error(`API error: ${response.status}${step ? ` (${step})` : ''}`);
  }

  const result = await response.json();

  // The data may come wrapped
  const data: ExtensionData = result.data || result;

  // The token changed while this request was in flight - the response belongs to
  // the previous account, so return it to this caller but never cache it.
  if (generation !== tokenGeneration) {
    return data;
  }

  // Cache the data
  cachedData = data;
  lastFetchTime = now;

  // Store user data for quick access
  if (data.user) {
    await chrome.storage.local.set({ userData: data.user });
  }

  return data;
}
