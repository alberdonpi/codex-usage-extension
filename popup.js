// Codex Usage Monitor - Popup Script.
// Shared constants/helpers (WHAM_USAGE_URL, codexHeaders, THRESHOLDS,
// fetchWithTimeout, getStoredAuth/setStoredAuth/clearStoredAuth, parseAuthJson,
// mapWhamResponseToUsage, getCodexPlanInfo) are loaded from shared.js in popup.html.

const REFRESH_COOLDOWN_MS = 2000;
let isRefreshing = false;
let lastRefreshTime = 0;

function codexFetchError(responseOrError, context) {
  if (responseOrError?.name === 'AbortError') {
    return new Error('Request timed out. Please try again.');
  }
  const status = responseOrError?.status;
  if (status === 401 || status === 403) {
    const e = new Error('Token expired or invalid. Re-paste your auth.json.');
    e.isAuthError = true;
    return e;
  }
  return new Error(`${context} (${status || 'network'})`);
}

// Fetch wham/usage with Bearer auth. Returns the raw JSON; mapping to the
// renderer-friendly shape happens in mapWhamResponseToUsage.
async function fetchCodexUsageRaw(auth) {
  let response;
  try {
    response = await fetchWithTimeout(WHAM_USAGE_URL, {
      method: 'GET',
      credentials: 'omit',
      headers: codexHeaders(auth),
    });
  } catch (err) {
    throw codexFetchError(err, 'Request failed');
  }
  if (!response.ok) {
    throw codexFetchError(response, 'Request failed');
  }
  return await response.json();
}

const USAGE_LABELS = {
  five_hour: '5 Hour Limit',
  seven_day: 'Weekly Limit',
  code_review: 'Code Review',
  extra_usage: 'Credits',
};

const USAGE_SHORT_LABELS = {
  five_hour: '5h',
  seven_day: 'Weekly',
  code_review: 'Review',
  extra_usage: 'Credits',
};

const USAGE_PILL_COLORS = {
  five_hour: '#10a37f',     // teal
  seven_day: '#a855f7',     // purple
  code_review: '#60a5fa',   // blue
  extra_usage: '#facc15',   // yellow
};

const CURRENCY_SYMBOLS = { USD: '$', GBP: '£', EUR: '€', JPY: '¥' };
function currencySymbol(code) {
  return CURRENCY_SYMBOLS[code] || (code ? `${code} ` : '$');
}

// Elements
const loadingEl = document.getElementById('loading');
const errorEl = document.getElementById('error');
const contentEl = document.getElementById('content');
const onboardingEl = document.getElementById('onboarding');
const lastUpdatedEl = document.getElementById('last-updated');
const refreshBtn = document.getElementById('refresh-btn');
const errorMessageEl = errorEl.querySelector('.error-message');

// Convert an unknown usage key like "extra_codex_bengalfox" into a short
// human label "Codex Bengalfox" for fallback rendering when no _displayName
// is provided.
function prettifyKey(key) {
  return String(key)
    .replace(/^extra_/, '')
    .split('_')
    .filter(Boolean)
    .map(p => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

// Truncate a long display name into a pill-friendly token.
function shortenLabel(label) {
  if (!label) return '';
  // Take the first hyphenated segment, then trim to ~8 chars.
  const head = String(label).split(/[-\s]/)[0];
  return head.length > 10 ? head.slice(0, 9) + '…' : head;
}

function getColorClass(utilization) {
  if (utilization >= THRESHOLDS.RED) return 'red';
  if (utilization >= THRESHOLDS.ORANGE) return 'orange';
  if (utilization >= THRESHOLDS.YELLOW) return 'yellow';
  return 'green';
}

function getRelativeTime(isoString) {
  if (!isoString) return null;
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return null;
  const now = new Date();
  const diffMs = date.getTime() - now.getTime();
  if (diffMs <= 0) return 'now';
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays > 0) {
    const remainingHours = diffHours % 24;
    return `${diffDays}d ${remainingHours}h`;
  }
  if (diffHours > 0) {
    const remainingMins = diffMins % 60;
    return `${diffHours}h ${remainingMins}m`;
  }
  return `${diffMins}m`;
}

function formatLastUpdated(date) {
  const now = new Date();
  const diffMs = now - date;
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 1) return 'Updated just now';
  if (diffMins < 60) return `Updated ${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  return `Updated ${diffHours}h ago`;
}

function formatCurrency(cents, currencyCode) {
  const sym = currencySymbol(currencyCode);
  return `${sym}${(cents / 100).toFixed(2)}`;
}

const WORKDAY_DEFAULTS = {
  workStartTime: '09:30',
  workEndTime: '22:00',
  workTimezone: 'auto',
};

const TIMEZONE_OPTIONS = [
  { value: 'auto', label: 'Auto (browser)' },
  { value: 'Asia/Makassar', label: 'Bali (WITA)' },
  { value: 'Asia/Jakarta', label: 'Jakarta (WIB)' },
  { value: 'Europe/London', label: 'London' },
  { value: 'America/Los_Angeles', label: 'Los Angeles' },
  { value: 'Europe/Madrid', label: 'Madrid' },
  { value: 'America/New_York', label: 'New York' },
  { value: 'Asia/Singapore', label: 'Singapore' },
  { value: 'Asia/Tokyo', label: 'Tokyo' },
  { value: 'UTC', label: 'UTC' },
];

async function getWorkdaySettings() {
  const cached = await chrome.storage.local.get(['workStartTime', 'workEndTime', 'workTimezone']);
  return { ...WORKDAY_DEFAULTS, ...cached };
}

async function saveWorkdaySettings(patch) {
  await chrome.storage.local.set(patch);
}

function parseHHMM(str) {
  if (typeof str !== 'string') return null;
  const m = str.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function formatHHMM(totalMin) {
  const h = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function formatDurationShort(minutes) {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (rem === 0) return `${h}h`;
  return `${h}h ${rem}m`;
}

function resolveTimezone(tz) {
  if (!tz || tz === 'auto') {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  }
  return tz;
}

function localMinutesInZone(date, tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const hh = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10);
    const mm = parseInt(parts.find(p => p.type === 'minute')?.value || '0', 10);
    return (hh % 24) * 60 + mm;
  } catch {
    return date.getHours() * 60 + date.getMinutes();
  }
}

function getWorkdayProgress(now, settings) {
  const tz = resolveTimezone(settings.workTimezone);
  const startMin = parseHHMM(settings.workStartTime) ?? parseHHMM(WORKDAY_DEFAULTS.workStartTime);
  const endMin = parseHHMM(settings.workEndTime) ?? parseHHMM(WORKDAY_DEFAULTS.workEndTime);
  const nowMin = localMinutesInZone(now, tz);

  let totalMin, elapsedMin, phase;

  if (endMin > startMin) {
    totalMin = endMin - startMin;
    if (nowMin < startMin) { elapsedMin = 0; phase = 'before'; }
    else if (nowMin >= endMin) { elapsedMin = totalMin; phase = 'after'; }
    else { elapsedMin = nowMin - startMin; phase = 'active'; }
  } else if (endMin < startMin) {
    totalMin = (24 * 60 - startMin) + endMin;
    if (nowMin >= startMin) { elapsedMin = nowMin - startMin; phase = 'active'; }
    else if (nowMin < endMin) { elapsedMin = (24 * 60 - startMin) + nowMin; phase = 'active'; }
    else { elapsedMin = totalMin; phase = 'after'; }
  } else {
    totalMin = 0; elapsedMin = 0; phase = 'before';
  }

  const fraction = totalMin > 0 ? Math.min(1, Math.max(0, elapsedMin / totalMin)) : 0;
  return {
    tz, startMin, endMin, totalMin, elapsedMin, fraction, phase,
    workStartLocal: formatHHMM(startMin),
    workEndLocal: formatHHMM(endMin),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

function buildCycleGlasses(startDate, resetDate) {
  const cycleStartMs = startDate.getTime();
  const resetMs = resetDate.getTime();
  const totalMs = resetMs - cycleStartMs;

  const startDay = new Date(cycleStartMs);
  startDay.setHours(0, 0, 0, 0);
  const midnightAfterStart = startDay.getTime() + DAY_MS;

  const resetDay = new Date(resetMs);
  resetDay.setHours(0, 0, 0, 0);
  const midnightOfReset = resetDay.getTime();

  const startSliverMs = Math.max(0, Math.min(totalMs, midnightAfterStart - cycleStartMs));
  const endSliverMs = Math.max(0, Math.min(totalMs, resetMs - midnightOfReset));

  const glasses = [];
  glasses.push({
    column: 0,
    sub: 'bottom',
    durationMs: startSliverMs,
    budgetShare: (startSliverMs / totalMs) * 100,
    calendarDate: new Date(cycleStartMs),
  });
  for (let i = 0; i < 6; i++) {
    const dayStart = new Date(midnightAfterStart + i * DAY_MS);
    glasses.push({
      column: i + 1,
      sub: 'whole',
      durationMs: DAY_MS,
      budgetShare: (DAY_MS / totalMs) * 100,
      calendarDate: dayStart,
    });
  }
  glasses.push({
    column: 0,
    sub: 'top',
    durationMs: endSliverMs,
    budgetShare: (endSliverMs / totalMs) * 100,
    calendarDate: new Date(resetMs),
  });

  let cum = 0;
  for (const g of glasses) {
    g.cumStart = cum;
    g.cumEnd = cum + g.budgetShare;
    cum = g.cumEnd;
  }
  return glasses;
}

function getActiveGlassIndex(glasses, now) {
  const todayStr = now.toDateString();
  const startDateStr = glasses[0].calendarDate.toDateString();
  const resetDateStr = glasses[7].calendarDate.toDateString();
  const nowMs = now.getTime();
  if (todayStr === startDateStr && nowMs >= glasses[0].calendarDate.getTime()) return 0;
  if (todayStr === resetDateStr && nowMs < glasses[7].calendarDate.getTime()) return 7;
  for (let i = 1; i <= 6; i++) {
    if (glasses[i].calendarDate.toDateString() === todayStr) return i;
  }
  const cycleStartMs = glasses[0].calendarDate.getTime();
  const elapsedMs = Math.max(0, nowMs - cycleStartMs);
  let cumMs = 0;
  for (let i = 0; i < glasses.length; i++) {
    cumMs += glasses[i].durationMs;
    if (elapsedMs <= cumMs) return i;
  }
  return glasses.length - 1;
}

function getCycleDayLabel(startDate, now) {
  const startDay = new Date(startDate);
  startDay.setHours(0, 0, 0, 0);
  const firstFullDayMs = startDay.getTime() + DAY_MS;
  const todayMid = new Date(now);
  todayMid.setHours(0, 0, 0, 0);
  const diffDays = Math.floor((todayMid.getTime() - firstFullDayMs) / DAY_MS);
  return Math.max(1, Math.min(7, diffDays + 1));
}

function computeCycleWindow(sevenDay) {
  if (!sevenDay || typeof sevenDay.utilization !== 'number' || !sevenDay.resets_at) return null;
  const resetDate = new Date(sevenDay.resets_at);
  const startDate = new Date(resetDate.getTime() - 7 * DAY_MS);
  const now = new Date();
  const elapsedMs = Math.max(0, now.getTime() - startDate.getTime());
  const elapsedDays = Math.min(7, elapsedMs / DAY_MS);
  const remainingDays = Math.max(0, 7 - elapsedDays);
  const util = sevenDay.utilization;
  const normalDaily = 100 / 7;
  const glasses = buildCycleGlasses(startDate, resetDate);
  const activeGlass = glasses[getActiveGlassIndex(glasses, now)];
  const dayNumber = getCycleDayLabel(startDate, now);
  const expectedByEndOfToday = activeGlass.cumEnd;
  const catchUpBudget = Math.max(0, expectedByEndOfToday - util);
  const allowanceDelta = catchUpBudget - normalDaily;
  return {
    resetDate, startDate, now, elapsedMs, elapsedDays, remainingDays,
    util, normalDaily, dayNumber, catchUpBudget, allowanceDelta,
  };
}

function renderUsageItem(key, data, opts = {}) {
  if (!data) return null;
  const utilization = typeof data.utilization === 'number'
    ? data.utilization
    : (key === 'extra_usage' && data.is_enabled ? 0 : null);
  if (utilization === null || utilization < 0) return null;

  const label = data._displayName || USAGE_LABELS[key] || prettifyKey(key);
  const colorClass = getColorClass(utilization);
  const resetTime = getRelativeTime(data.resets_at);

  const item = document.createElement('div');
  item.className = 'usage-item' + (opts.compact ? ' usage-item-compact' : '');

  const header = document.createElement('div');
  header.className = 'usage-header';

  const labelSpan = document.createElement('span');
  labelSpan.className = 'usage-label';
  labelSpan.textContent = label;

  const valueSpan = document.createElement('span');
  valueSpan.className = `usage-value ${colorClass}`;
  valueSpan.textContent = `${utilization.toFixed(1)}%`;

  header.appendChild(labelSpan);
  header.appendChild(valueSpan);

  const barContainer = document.createElement('div');
  barContainer.className = 'usage-bar';

  const barFill = document.createElement('div');
  barFill.className = `usage-bar-fill ${colorClass}`;
  barFill.style.width = `${Math.min(utilization, 100)}%`;
  barContainer.appendChild(barFill);

  // Divide weekly bars into 7 equal sections with tick markers
  if (key === 'seven_day') {
    for (let i = 1; i < 7; i++) {
      const tick = document.createElement('div');
      tick.className = 'usage-bar-tick';
      tick.style.left = `${(i * 100 / 7).toFixed(3)}%`;
      barContainer.appendChild(tick);
    }
  }

  item.appendChild(header);
  item.appendChild(barContainer);

  if (key === 'extra_usage' && typeof data.used_credits === 'number') {
    const creditsDiv = document.createElement('div');
    creditsDiv.className = 'usage-credits';
    const cur = data.currency;
    creditsDiv.textContent = data.monthly_limit != null
      ? `${formatCurrency(data.used_credits, cur)} / ${formatCurrency(data.monthly_limit, cur)}`
      : `${formatCurrency(data.used_credits, cur)} used`;
    item.appendChild(creditsDiv);
  }

  if (resetTime && !opts.hideReset) {
    const resetDiv = document.createElement('div');
    resetDiv.className = 'usage-reset';

    const absEl = document.createElement('span');
    absEl.className = 'usage-reset-abs';
    absEl.textContent = `Resets ${formatResetAbsolute(data.resets_at)}`;

    const relEl = document.createElement('span');
    relEl.className = 'usage-reset-rel';
    relEl.textContent = `in ${resetTime}`;

    resetDiv.appendChild(absEl);
    resetDiv.appendChild(relEl);
    item.appendChild(resetDiv);
  }

  return item;
}

function formatResetAbsolute(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return '';
  const weekday = d.toLocaleDateString(undefined, { weekday: 'short' });
  const day = d.getDate();
  const time = d.toLocaleTimeString(undefined, {
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  return `${weekday} ${day} at ${time}`;
}

function renderLimitPill(key, data) {
  if (!data) return null;
  const utilization = typeof data.utilization === 'number'
    ? data.utilization
    : (key === 'extra_usage' && data.is_enabled ? 0 : null);
  if (utilization === null || utilization < 0) return null;

  const fullLabel = data._displayName || USAGE_LABELS[key] || prettifyKey(key);
  const shortLabel = USAGE_SHORT_LABELS[key] || shortenLabel(fullLabel);
  const colorClass = getColorClass(utilization);
  const dotColor = USAGE_PILL_COLORS[key] || '#6b7280';

  const pill = document.createElement('span');
  pill.className = 'limit-pill';
  pill.title = `${fullLabel}: ${utilization.toFixed(1)}%`;

  const dot = document.createElement('span');
  dot.className = 'limit-pill-dot';
  dot.style.backgroundColor = dotColor;

  const name = document.createElement('span');
  name.className = 'limit-pill-name';
  name.textContent = shortLabel;

  const pct = document.createElement('span');
  pct.className = `limit-pill-pct ${colorClass}`;
  pct.textContent = `${Math.round(utilization)}%`;

  pill.appendChild(dot);
  pill.appendChild(name);
  pill.appendChild(pct);
  return pill;
}

function renderPlanBadge(planRaw) {
  const planBadgeEl = document.getElementById('plan-badge');
  if (!planBadgeEl) return;
  if (!planRaw) {
    planBadgeEl.textContent = '';
    planBadgeEl.className = 'plan-badge';
    return;
  }
  const { plan, multiplier } = getCodexPlanInfo(planRaw);
  planBadgeEl.textContent = multiplier ? `${plan} ${multiplier}` : plan;
  planBadgeEl.className = `plan-badge plan-${plan.toLowerCase()}`;
  planBadgeEl.title = String(planRaw);
}

// Render the Limits panel: pills (collapsed) + compact bars (expanded).
// Includes only the "secondary" limits — seven_day (weekly) is shown
// inside the Today panel.
function renderLimitsPanel(usage) {
  const wrapper = document.getElementById('limits-wrapper');
  const pillsEl = document.getElementById('limits-pills');
  const barsEl = document.getElementById('limits-bars');
  if (!wrapper || !pillsEl || !barsEl) return;

  pillsEl.innerHTML = '';
  barsEl.innerHTML = '';

  const primary = ['five_hour', 'code_review', 'extra_usage'];
  const skip = new Set(['seven_day']); // rendered in Today panel
  const seen = new Set([...primary, ...skip]);
  const extras = Object.keys(usage || {}).filter(k => !seen.has(k));
  const order = [...primary, ...extras];

  let any = false;
  for (const key of order) {
    const pill = renderLimitPill(key, usage[key]);
    if (pill) {
      pillsEl.appendChild(pill);
      any = true;
    }
    const bar = renderUsageItem(key, usage[key], { compact: true });
    if (bar) barsEl.appendChild(bar);
  }

  if (!any) {
    wrapper.classList.add('hidden');
    return;
  }
  wrapper.classList.remove('hidden');
}

function showLoading() {
  loadingEl.classList.remove('hidden');
  errorEl.classList.add('hidden');
  contentEl.classList.add('hidden');
  onboardingEl.classList.add('hidden');
}

function showError(message, isAuthError = false) {
  loadingEl.classList.add('hidden');
  errorEl.classList.remove('hidden');
  contentEl.classList.add('hidden');
  onboardingEl.classList.add('hidden');
  errorMessageEl.textContent = message;
  const reauthBtn = document.getElementById('error-reauth-btn');
  if (reauthBtn) reauthBtn.classList.toggle('hidden', !isAuthError);
}

function showContent() {
  loadingEl.classList.add('hidden');
  errorEl.classList.add('hidden');
  contentEl.classList.remove('hidden');
  onboardingEl.classList.add('hidden');
}

function showOnboarding(prefill) {
  loadingEl.classList.add('hidden');
  errorEl.classList.add('hidden');
  contentEl.classList.add('hidden');
  onboardingEl.classList.remove('hidden');
  const input = document.getElementById('auth-input');
  if (input && prefill != null) input.value = prefill;
  const errEl = document.getElementById('auth-error');
  if (errEl) {
    errEl.classList.add('hidden');
    errEl.textContent = '';
  }
}

async function showOfflineWithCache(mappedUsage, planRaw, lastUpdatedTime) {
  renderPlanBadge(planRaw);
  await renderTodaySection(mappedUsage);
  await renderWeekOverview(mappedUsage);
  renderLimitsPanel(mappedUsage);
  showContent();

  const statusText = lastUpdatedTime
    ? `Offline - ${formatLastUpdated(new Date(lastUpdatedTime))}`
    : 'Offline - showing cached data';
  lastUpdatedEl.textContent = statusText;
  lastUpdatedEl.classList.add('offline');
}

async function loadUsage(showLoadingState = true) {
  if (showLoadingState) showLoading();
  refreshBtn.classList.add('spinning');

  const auth = await getStoredAuth();
  if (!auth) {
    refreshBtn.classList.remove('spinning');
    showOnboarding('');
    return;
  }

  // Render settings up front so the user can clear-token / change badge
  // even if the fetch fails.
  await renderSettings(auth);

  if (!navigator.onLine) {
    const cached = await chrome.storage.local.get(['usageData', 'planRaw', 'lastUpdated']);
    if (cached.usageData) {
      await showOfflineWithCache(cached.usageData, cached.planRaw, cached.lastUpdated);
    } else {
      showError('You are offline. Please connect to the internet.');
    }
    refreshBtn.classList.remove('spinning');
    return;
  }

  try {
    const rawAtMs = Date.now();
    const raw = await fetchCodexUsageRaw(auth);
    console.log('[CodexUsage] raw wham/usage response:', raw);

    const { usage, plan } = mapWhamResponseToUsage(raw, rawAtMs);
    if (!usage || Object.keys(usage).length === 0) {
      throw new Error('Got response but no recognized usage fields. Check console for raw shape.');
    }

    renderPlanBadge(plan);
    renderTodaySection(usage);
    renderLimitsPanel(usage);
    renderWeekOverview(usage);
    document.getElementById('inline-error')?.classList.add('hidden');
    showContent();

    lastUpdatedEl.classList.remove('offline');
    const now = new Date();
    lastUpdatedEl.textContent = formatLastUpdated(now);

    await chrome.storage.local.set({
      usageData: usage,
      planRaw: plan,
      lastUpdated: now.toISOString(),
    });

    // Re-render account info now that we know the plan
    renderAccountInfo(plan, auth);
  } catch (error) {
    console.error('Failed to fetch Codex usage:', error);
    refreshBtn.classList.remove('spinning');

    const cached = await chrome.storage.local.get(['usageData', 'planRaw', 'lastUpdated']);
    if (cached.usageData && !error.isAuthError) {
      await showOfflineWithCache(cached.usageData, cached.planRaw, cached.lastUpdated);
      const inlineEl = document.getElementById('inline-error');
      if (inlineEl) {
        inlineEl.innerHTML = '';
        const errorDiv = document.createElement('div');
        errorDiv.className = 'usage-error';
        errorDiv.textContent = error.message || 'Failed to fetch usage';
        inlineEl.appendChild(errorDiv);
        inlineEl.classList.remove('hidden');
      }
      return;
    }

    showError(error.message || 'Failed to fetch usage', !!error.isAuthError);
  } finally {
    refreshBtn.classList.remove('spinning');
  }
}

async function renderTodaySection(usage) {
  const wrapper = document.getElementById('today-wrapper');
  const container = document.getElementById('today');
  if (!wrapper || !container) return;

  const cycle = computeCycleWindow(usage?.seven_day);
  if (!cycle) {
    wrapper.classList.add('hidden');
    return;
  }

  const settings = await getWorkdaySettings();
  const workday = getWorkdayProgress(new Date(), settings);

  const workFraction = workday.totalMin > 0 ? workday.fraction : 1;
  const releasedNow = cycle.catchUpBudget * workFraction;

  const headerEl = container.querySelector('.today-header');
  const workdayEl = container.querySelector('.today-workday');
  const weeklyEl = container.querySelector('.today-weekly');
  headerEl.innerHTML = '';
  workdayEl.innerHTML = '';
  if (weeklyEl) weeklyEl.innerHTML = '';

  const budgetRow = document.createElement('div');
  budgetRow.className = 'today-budget-row';

  const budgetLabel = document.createElement('span');
  budgetLabel.className = 'today-budget-label';
  budgetLabel.textContent = 'Budget today';
  budgetRow.appendChild(budgetLabel);

  const budgetValue = document.createElement('span');
  budgetValue.className = 'today-budget-value';

  if (cycle.catchUpBudget <= 0) {
    const over = document.createElement('span');
    over.className = 'today-budget-left over';
    over.textContent = 'Over budget';
    budgetValue.appendChild(over);
  } else {
    const leftNum = document.createElement('span');
    leftNum.className = 'today-budget-left';
    leftNum.textContent = `${cycle.catchUpBudget.toFixed(1)}%`;
    budgetValue.appendChild(leftNum);
  }
  budgetRow.appendChild(budgetValue);
  headerEl.appendChild(budgetRow);

  const deltaEl = document.createElement('div');
  deltaEl.className = 'today-allowance-delta';
  const deltaSign = cycle.allowanceDelta >= 0 ? '+' : '';
  const deltaClass = cycle.allowanceDelta > 0.5 ? 'under'
    : cycle.allowanceDelta < -0.5 ? 'over'
    : 'on-track';
  deltaEl.classList.add(deltaClass);
  if (cycle.remainingDays < 0.01) {
    deltaEl.textContent = 'Cycle resets soon';
  } else {
    deltaEl.textContent = `${deltaSign}${cycle.allowanceDelta.toFixed(1)}% vs ${cycle.normalDaily.toFixed(1)}% normal`;
  }
  headerEl.appendChild(deltaEl);

  const workBar = document.createElement('div');
  workBar.className = 'today-progress-bar';
  const workFill = document.createElement('div');
  workFill.className = 'today-progress-fill slot';
  workFill.style.width = `${(workFraction * 100).toFixed(1)}%`;
  workBar.appendChild(workFill);
  workdayEl.appendChild(workBar);

  const workMeta = document.createElement('div');
  workMeta.className = 'today-meta';
  const remainingMin = Math.max(0, workday.totalMin - workday.elapsedMin);
  let workText;
  if (workday.totalMin <= 0) {
    workText = 'No work window configured';
  } else if (workday.phase === 'before') {
    workText = `Workday starts at ${workday.workStartLocal}`;
  } else if (workday.phase === 'after') {
    workText = 'Workday over';
  } else {
    workText = `${formatDurationShort(remainingMin)} workday left`;
  }
  if (cycle.catchUpBudget > 0 && workday.phase !== 'before') {
    workMeta.textContent = `${releasedNow.toFixed(1)}% available · ${workText}`;
  } else {
    workMeta.textContent = workText;
  }
  workdayEl.appendChild(workMeta);

  if (weeklyEl && usage?.seven_day) {
    const weeklyBar = renderUsageItem('seven_day', usage.seven_day, { compact: true });
    if (weeklyBar) weeklyEl.appendChild(weeklyBar);
  }

  wrapper.classList.remove('hidden');
}

async function renderWeekOverview(usage) {
  const wrapper = document.getElementById('week-overview-wrapper');
  const container = document.getElementById('week-overview');
  if (!container || !wrapper) return;

  const sevenDay = usage?.seven_day;
  if (!sevenDay || typeof sevenDay.utilization !== 'number' || !sevenDay.resets_at) {
    wrapper.classList.add('hidden');
    return;
  }

  const resetDate = new Date(sevenDay.resets_at);
  const startDate = new Date(resetDate.getTime() - 7 * DAY_MS);
  const now = new Date();
  const glasses = buildCycleGlasses(startDate, resetDate);
  const activeIdx = getActiveGlassIndex(glasses, now);
  const activeGlass = glasses[activeIdx];
  const activeCol = activeGlass.column;

  const util = sevenDay.utilization;
  const expectedUtil = activeGlass.cumEnd;
  const delta = util - expectedUtil;
  const catchUpBudget = Math.max(0, expectedUtil - util);

  const captionEl = container.querySelector('.week-today-caption');
  if (captionEl) {
    captionEl.innerHTML = '';
    const todayWeekday = now.toLocaleDateString(undefined, { weekday: 'short' });
    const todayNum = now.getDate();
    const captionLabel = document.createElement('span');
    captionLabel.className = 'week-caption-label';
    captionLabel.textContent = 'Today · ';
    const captionDate = document.createElement('span');
    captionDate.className = 'week-caption-date';
    captionDate.textContent = `${todayWeekday} ${todayNum}`;
    captionEl.appendChild(captionLabel);
    captionEl.appendChild(captionDate);
  }

  const chartEl = container.querySelector('.week-chart');
  chartEl.innerHTML = '';

  const dayLabels = document.createElement('div');
  dayLabels.className = 'week-day-labels';
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  for (let colIdx = 0; colIdx < 7; colIdx++) {
    const label = document.createElement('span');
    label.className = 'week-day-label';

    const nameEl = document.createElement('span');
    nameEl.className = 'week-day-name';
    const dateEl = document.createElement('span');
    dateEl.className = 'week-day-date';

    if (colIdx === 0) {
      const startCal = glasses[0].calendarDate;
      const endCal = glasses[7].calendarDate;
      nameEl.textContent = dayNames[startCal.getDay()];
      dateEl.textContent = `${startCal.getDate()}·${endCal.getDate()}`;
      label.title = `${startCal.toLocaleDateString()} – ${endCal.toLocaleDateString()}`;
    } else {
      const cal = glasses[colIdx].calendarDate;
      nameEl.textContent = dayNames[cal.getDay()];
      dateEl.textContent = String(cal.getDate());
      label.title = cal.toLocaleDateString();
    }

    label.appendChild(nameEl);
    label.appendChild(dateEl);
    if (colIdx === activeCol) label.classList.add('today');
    dayLabels.appendChild(label);
  }
  chartEl.appendChild(dayLabels);

  const barsRow = document.createElement('div');
  barsRow.className = 'week-bars';

  const fillFractionFor = (g) => {
    if (g.budgetShare <= 0) return 0;
    if (util >= g.cumEnd) return 1;
    if (util <= g.cumStart) return 0;
    return (util - g.cumStart) / g.budgetShare;
  };
  const classifyFill = (g, frac) => {
    if (g === activeGlass) return 'current';
    if (frac <= 0) return 'future';
    if (g.cumStart >= activeGlass.cumEnd) return 'over';
    return 'under';
  };
  const buildSubGlass = (g, sub) => {
    const slot = document.createElement('div');
    slot.className = `sub-glass ${sub}`;
    const heightPct = (g.durationMs / DAY_MS) * 100;
    slot.style.height = `calc(${heightPct.toFixed(2)}% - 2px)`;
    const frac = fillFractionFor(g);
    const fill = document.createElement('div');
    fill.className = `week-bar-fill ${classifyFill(g, frac)}`;
    fill.style.height = `${(frac * 100).toFixed(1)}%`;
    slot.appendChild(fill);
    return slot;
  };

  for (let colIdx = 0; colIdx < 7; colIdx++) {
    const col = document.createElement('div');
    col.className = 'week-bar-col';
    const bar = document.createElement('div');
    bar.className = 'week-bar';

    if (colIdx === 0) {
      bar.classList.add('merged');
      bar.appendChild(buildSubGlass(glasses[7], 'top'));
      bar.appendChild(buildSubGlass(glasses[0], 'bottom'));
    } else {
      const g = glasses[colIdx];
      const frac = fillFractionFor(g);
      const fill = document.createElement('div');
      fill.className = `week-bar-fill ${classifyFill(g, frac)}`;
      fill.style.height = `${(frac * 100).toFixed(1)}%`;
      bar.appendChild(fill);
    }
    if (colIdx === activeCol) col.classList.add('current-day');

    col.appendChild(bar);
    barsRow.appendChild(col);
  }
  chartEl.appendChild(barsRow);

  const statsEl = container.querySelector('.week-stats');
  statsEl.innerHTML = '';

  const deltaSign = delta >= 0 ? '+' : '';
  const deltaClass = delta > 5 ? 'over' : delta < -5 ? 'under' : 'on-track';

  const stats = [
    { label: 'Day', value: `${getCycleDayLabel(startDate, now)} of 7` },
    { label: 'Used', value: `${util.toFixed(0)}%`, sub: `vs ${expectedUtil.toFixed(0)}% expected` },
    { label: 'Pace', value: `${deltaSign}${delta.toFixed(0)}%`, className: deltaClass },
    { label: 'Budget/today', value: `${catchUpBudget.toFixed(1)}%`, sub: `to hit pace` },
  ];

  for (const s of stats) {
    const stat = document.createElement('div');
    stat.className = 'week-stat';

    const label = document.createElement('span');
    label.className = 'week-stat-label';
    label.textContent = s.label;

    const value = document.createElement('span');
    value.className = `week-stat-value ${s.className || ''}`;
    value.textContent = s.value;

    stat.appendChild(label);
    stat.appendChild(value);

    if (s.sub) {
      const sub = document.createElement('span');
      sub.className = 'week-stat-sub';
      sub.textContent = s.sub;
      stat.appendChild(sub);
    }
    statsEl.appendChild(stat);
  }

  wrapper.classList.remove('hidden');
}

function toggleSection(sectionId) {
  const section = document.getElementById(sectionId);
  const btn = section?.previousElementSibling;
  section?.classList.toggle('collapsed');
  btn?.classList.toggle('section-collapsed');
}

function toggleSettings() {
  const panel = document.getElementById('settings-panel');
  const btn = document.getElementById('settings-btn');
  panel.classList.toggle('hidden');
  btn.classList.toggle('active');
}

function renderAccountInfo(planRaw, auth) {
  const container = document.getElementById('account-info');
  if (!container) return;
  container.innerHTML = '';

  const { plan, multiplier } = getCodexPlanInfo(planRaw);
  const acctIdShort = auth?.account_id
    ? `${auth.account_id.slice(0, 6)}…${auth.account_id.slice(-4)}`
    : '—';

  const rows = [
    ['Plan', multiplier ? `${plan} ${multiplier}` : plan],
    ['Account', acctIdShort],
  ];

  for (const [label, value] of rows) {
    const row = document.createElement('div');
    row.className = 'account-row';
    const l = document.createElement('span');
    l.className = 'account-label';
    l.textContent = label;
    const v = document.createElement('span');
    v.className = 'account-value';
    v.textContent = value;
    row.appendChild(l);
    row.appendChild(v);
    container.appendChild(row);
  }
}

async function renderSettings(auth) {
  const cached = await chrome.storage.local.get(['planRaw', 'badgeMetric']);
  renderAccountInfo(cached.planRaw, auth);

  const badgeMetricEl = document.getElementById('badge-metric');
  if (badgeMetricEl) {
    badgeMetricEl.value = cached.badgeMetric || 'five_hour';
  }

  const workday = await getWorkdaySettings();
  const startEl = document.getElementById('work-start');
  const endEl = document.getElementById('work-end');
  const tzEl = document.getElementById('work-timezone');
  if (startEl) startEl.value = workday.workStartTime;
  if (endEl) endEl.value = workday.workEndTime;
  if (tzEl) {
    if (tzEl.options.length === 0) {
      for (const opt of TIMEZONE_OPTIONS) {
        const option = document.createElement('option');
        option.value = opt.value;
        option.textContent = opt.label;
        tzEl.appendChild(option);
      }
    }
    const hasMatch = TIMEZONE_OPTIONS.some(o => o.value === workday.workTimezone);
    if (!hasMatch) {
      const option = document.createElement('option');
      option.value = workday.workTimezone;
      option.textContent = workday.workTimezone;
      tzEl.appendChild(option);
    }
    tzEl.value = workday.workTimezone;
  }
}

async function onWorkdayChange() {
  const start = document.getElementById('work-start')?.value || WORKDAY_DEFAULTS.workStartTime;
  const end = document.getElementById('work-end')?.value || WORKDAY_DEFAULTS.workEndTime;
  const tz = document.getElementById('work-timezone')?.value || WORKDAY_DEFAULTS.workTimezone;
  await saveWorkdaySettings({
    workStartTime: start,
    workEndTime: end,
    workTimezone: tz,
  });
  const cached = await chrome.storage.local.get(['usageData']);
  if (cached.usageData) {
    renderTodaySection(cached.usageData);
    renderWeekOverview(cached.usageData);
  }
}

async function onBadgeMetricChange(event) {
  const metric = event.target.value;
  await chrome.storage.local.set({ badgeMetric: metric });
  chrome.runtime.sendMessage({ type: 'updateBadge' });
}

async function onAuthSave() {
  const input = document.getElementById('auth-input');
  const errEl = document.getElementById('auth-error');
  const text = input?.value || '';
  try {
    const auth = parseAuthJson(text);
    await setStoredAuth(auth);
    errEl.classList.add('hidden');
    errEl.textContent = '';
    chrome.runtime.sendMessage({ type: 'updateBadge' });
    loadUsage();
  } catch (e) {
    errEl.textContent = e.message || 'Could not parse auth.json';
    errEl.classList.remove('hidden');
  }
}

async function onClearAuth() {
  await clearStoredAuth();
  chrome.runtime.sendMessage({ type: 'updateBadge' });
  showOnboarding('');
}

document.addEventListener('DOMContentLoaded', () => {
  loadUsage().catch(error => {
    console.error('Unhandled error in loadUsage:', error);
    showError('An unexpected error occurred');
  });

  document.querySelectorAll('.section-toggle[data-section]').forEach(btn => {
    btn.addEventListener('click', () => toggleSection(btn.dataset.section));
  });

  document.getElementById('settings-btn')?.addEventListener('click', toggleSettings);
  document.getElementById('badge-metric')?.addEventListener('change', onBadgeMetricChange);
  document.getElementById('work-start')?.addEventListener('change', onWorkdayChange);
  document.getElementById('work-end')?.addEventListener('change', onWorkdayChange);
  document.getElementById('work-timezone')?.addEventListener('change', onWorkdayChange);

  document.getElementById('auth-save-btn')?.addEventListener('click', onAuthSave);
  document.getElementById('clear-auth-btn')?.addEventListener('click', onClearAuth);
  document.getElementById('error-reauth-btn')?.addEventListener('click', () => showOnboarding(''));
});

refreshBtn.addEventListener('click', async () => {
  const now = Date.now();
  if (isRefreshing || (now - lastRefreshTime) < REFRESH_COOLDOWN_MS) return;
  isRefreshing = true;
  lastRefreshTime = now;
  try {
    await loadUsage(false);
  } catch (error) {
    console.error('Refresh error:', error);
  } finally {
    isRefreshing = false;
  }
});
