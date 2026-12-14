/**
 * Content script for the app (app.kindknock.com, and app.myminifunnel.com until the switch)
 * Reads auth token from localStorage and sends to background script
 */
export default defineContentScript({
  matches: ['https://app.kindknock.com/*', 'https://app.myminifunnel.com/*'],
  runAt: 'document_idle',

  main() {
    // Get auth data from localStorage
    function getAuthData() {
      return {
        token: localStorage.getItem('base44_access_token'),
        appId: localStorage.getItem('base44_app_id'),
        serverUrl: localStorage.getItem('base44_server_url'),
      };
    }

    let lastSentToken: string | null = null;

    // Send auth token to background script. Returns true once a token has been sent.
    function sendAuthToken(): boolean {
      const authData = getAuthData();
      if (!authData.token || authData.token === lastSentToken) return false;

      lastSentToken = authData.token;
      try {
        chrome.runtime.sendMessage({
          type: 'AUTH_TOKEN_FOUND',
          data: authData,
        });
      } catch {
        // Extension was reloaded out from under this script - nothing to do.
        return false;
      }
      return true;
    }

    // Send immediately on load
    const sentOnLoad = sendAuthToken();

    // If the user was logged out, the token only appears once they finish logging
    // in, often on this very tab. The `storage` event does not fire in the tab that
    // wrote the value, so without this the token is never picked up and the sidebar
    // sits on "Connect account" with no explanation. Watch for it for a couple of
    // minutes, which covers a login.
    if (!sentOnLoad) {
      const deadline = Date.now() + 120_000;
      const poll = setInterval(() => {
        if (sendAuthToken() || Date.now() > deadline) {
          clearInterval(poll);
        }
      }, 1000);
    }

    // Catch a login that completed in another tab
    window.addEventListener('storage', (e) => {
      if (e.key === 'base44_access_token') {
        sendAuthToken();
      }
    });

    // Coming back to this tab is a good moment to re-check
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        sendAuthToken();
      }
    });

    // Listen for requests from popup
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message.type === 'GET_AUTH_TOKEN') {
        sendResponse({ data: getAuthData() });
      }
    });
  },
});
