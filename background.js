// Codex Usage Monitor - Background Service Worker.
// Shared constants/helpers (WHAM_USAGE_URL, codexHeaders, THRESHOLDS,
// fetchWithTimeout, getStoredAuth, mapWhamResponseToUsage) come from shared.js.
importScripts('shared.js');

const REFRESH_INTERVAL_MINUTES = 5;

async function getBadgeMetric() {
  const cached = await chrome.storage.local.get(['badgeMetric']);
  return cached.badgeMetric || 'five_hour';
}

chrome.runtime.onInstalled.addListener(async () => {
  // Clean up legacy keys (none expected on first install, but keep parity
  // with the Claude extension's pattern in case of upgrade).
  await chrome.storage.local.remove(['orgId', 'orgData', 'allOrgs', 'badgeOrgId']);

  await chrome.alarms.create('refreshUsage', {
    periodInMinutes: REFRESH_INTERVAL_MINUTES,
  });

  await fetchAndUpdateBadge();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'refreshUsage') {
    fetchAndUpdateBadge();
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'updateBadge') {
    fetchAndUpdateBadge();
  }
});

async function fetchAndUpdateBadge() {
  try {
    const auth = await getStoredAuth();
    if (!auth) {
      // No token configured. Show a subtle red dot so the user notices the
      // toolbar icon and opens the popup to set things up.
      chrome.action.setBadgeText({ text: '·' });
      chrome.action.setBadgeBackgroundColor({ color: '#666' });
      return;
    }

    const fetchedAtMs = Date.now();
    const response = await fetchWithTimeout(WHAM_USAGE_URL, {
      method: 'GET',
      credentials: 'omit',
      headers: codexHeaders(auth),
    });

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        chrome.action.setBadgeText({ text: '!' });
        chrome.action.setBadgeBackgroundColor({ color: '#f87171' });
      } else {
        chrome.action.setBadgeText({ text: '' });
      }
      return;
    }

    const raw = await response.json();
    const { usage, plan } = mapWhamResponseToUsage(raw, fetchedAtMs);

    await chrome.storage.local.set({
      usageData: usage,
      planRaw: plan,
      lastUpdated: new Date(fetchedAtMs).toISOString(),
    });

    await updateBadge(usage);
  } catch (error) {
    console.error('Background fetch error:', error);
    chrome.action.setBadgeText({ text: '' });
  }
}

async function updateBadge(data) {
  const metric = await getBadgeMetric();

  if (metric === 'none') {
    chrome.action.setBadgeText({ text: '' });
    return;
  }

  const metricData = data?.[metric];
  if (!metricData ||
      typeof metricData.utilization !== 'number' ||
      metricData.utilization < 0) {
    chrome.action.setBadgeText({ text: '' });
    return;
  }

  const util = Math.round(metricData.utilization);

  let badgeColor = '#4ade80'; // green
  if (util >= THRESHOLDS.RED) badgeColor = '#f87171';
  else if (util >= THRESHOLDS.ORANGE) badgeColor = '#fb923c';
  else if (util >= THRESHOLDS.YELLOW) badgeColor = '#fbbf24';

  chrome.action.setBadgeBackgroundColor({ color: badgeColor });
  chrome.action.setBadgeText({ text: `${util}%` });
}
