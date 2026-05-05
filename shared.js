// Codex Usage Monitor — shared constants and helpers.
//
// Loaded by:
//   - background.js via importScripts('shared.js') (classic service worker).
//   - popup.html via <script src="shared.js"></script> before popup.js.
//
// Only globals defined here are intentionally shared. Keep this file free of
// DOM API usage so both contexts can consume it unchanged.

const WHAM_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';

const CODEX_USER_AGENT_LABEL = 'CodexUsageExtension';

// Build headers for a wham/usage request. The CLI uses an OAuth Bearer token
// and a ChatGPT-Account-Id header sourced from ~/.codex/auth.json.
function codexHeaders(auth) {
  const headers = {
    'Accept': 'application/json',
    'X-Requested-With': CODEX_USER_AGENT_LABEL,
  };
  if (auth?.access_token) {
    headers['Authorization'] = `Bearer ${auth.access_token}`;
  }
  if (auth?.account_id) {
    headers['ChatGPT-Account-Id'] = auth.account_id;
  }
  return headers;
}

// Utilization thresholds for color coding (percent).
const THRESHOLDS = {
  RED: 80,
  ORANGE: 60,
  YELLOW: 40,
};

const FETCH_TIMEOUT_MS = 15000;

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Auth storage. The user pastes ~/.codex/auth.json into the onboarding card;
// we extract the access_token and account_id and persist both.
async function getStoredAuth() {
  const cached = await chrome.storage.local.get(['codexAuth']);
  const auth = cached.codexAuth;
  if (!auth || !auth.access_token) return null;
  return auth;
}

async function setStoredAuth(auth) {
  await chrome.storage.local.set({ codexAuth: auth });
}

async function clearStoredAuth() {
  await chrome.storage.local.remove(['codexAuth', 'usageData', 'lastUpdated']);
}

// Extract { access_token, account_id } from raw auth.json text.
// auth.json shape (per Codex CLI):
//   { "OPENAI_API_KEY": null, "tokens": { "access_token": "eyJ...", "account_id": "...", ... }, "last_refresh": "..." }
// account_id may also live at tokens.account_id or under id_token claims; we
// try a few obvious paths.
function parseAuthJson(text) {
  if (!text || typeof text !== 'string') {
    throw new Error('Empty auth.json');
  }
  let obj;
  try {
    obj = JSON.parse(text.trim());
  } catch (e) {
    throw new Error('auth.json is not valid JSON');
  }
  const tokens = obj.tokens || obj;
  const access_token = tokens.access_token || obj.access_token;
  if (!access_token || typeof access_token !== 'string') {
    throw new Error('Could not find tokens.access_token in auth.json');
  }
  const account_id = tokens.account_id
    || obj.account_id
    || obj.ChatGPT_Account_Id
    || (typeof tokens.id_token === 'string' ? extractAccountIdFromIdToken(tokens.id_token) : null);
  if (!account_id) {
    throw new Error('Could not find account_id in auth.json (looked at tokens.account_id and id_token claims)');
  }
  return { access_token, account_id };
}

// Best-effort account_id pull from a JWT id_token's "https://api.openai.com/auth"
// custom claim. Returns null if not parseable.
function extractAccountIdFromIdToken(idToken) {
  try {
    const parts = idToken.split('.');
    if (parts.length < 2) return null;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    const auth = payload['https://api.openai.com/auth'];
    return auth?.chatgpt_account_id || auth?.account_id || null;
  } catch {
    return null;
  }
}

// Adapter: transform the real wham/usage response into the renderer-friendly
// shape that mirrors Claude's /usage output. Confirmed schema (probed live
// 2026-04-28 against a Pro Lite account):
//
//   {
//     plan_type: "prolite",
//     rate_limit: {
//       primary_window:   { used_percent, limit_window_seconds, reset_after_seconds, reset_at },
//       secondary_window: { ... }
//     },
//     code_review_rate_limit: null | { primary_window, secondary_window },
//     additional_rate_limits: [{ limit_name, metered_feature, rate_limit: { primary_window, secondary_window } }],
//     credits: { has_credits, unlimited, balance: "0", ... },
//     ...
//   }
//
// reset_at is a unix-epoch SECONDS integer (not ISO). We convert to ISO so the
// existing date-formatting helpers work unchanged. Per-feature additional
// limits are surfaced as `extra_<metered_feature>` keys with a _displayName.
function mapWhamResponseToUsage(raw, fetchedAtMs) {
  if (!raw || typeof raw !== 'object') return { usage: null, plan: null, raw };
  const anchorMs = typeof fetchedAtMs === 'number' ? fetchedAtMs : Date.now();
  const usage = {};

  const rl = raw.rate_limit;
  if (rl && typeof rl === 'object') {
    const five = normalizeWindow(rl.primary_window, anchorMs);
    if (five) usage.five_hour = five;
    const seven = normalizeWindow(rl.secondary_window, anchorMs);
    if (seven) usage.seven_day = seven;
  }

  const cr = raw.code_review_rate_limit;
  if (cr && typeof cr === 'object') {
    const w = normalizeWindow(cr.primary_window, anchorMs);
    if (w) usage.code_review = w;
  }

  if (Array.isArray(raw.additional_rate_limits)) {
    for (const arl of raw.additional_rate_limits) {
      const featureKey = arl.metered_feature || arl.limit_name;
      if (!featureKey || !arl.rate_limit) continue;
      const w = normalizeWindow(arl.rate_limit.primary_window, anchorMs);
      if (!w) continue;
      const key = `extra_${String(featureKey).toLowerCase().replace(/[^a-z0-9_]/g, '_')}`;
      w._displayName = arl.limit_name || featureKey;
      usage[key] = w;
    }
  }

  const credits = pickCredits(raw.credits);
  if (credits) usage.extra_usage = credits;

  const plan = raw.plan_type || raw.plan || raw.subscription || raw.tier || null;
  return { usage, plan, raw };
}

// Convert a single window object { used_percent, reset_at, reset_after_seconds }
// into the renderer shape { utilization, resets_at: ISO }. Returns null if the
// window is missing or has no numeric used_percent. anchorMs is the wall-clock
// time the response was fetched — used to convert reset_after_seconds into an
// absolute timestamp accurately when reset_at is unavailable.
function normalizeWindow(w, anchorMs) {
  if (!w || typeof w !== 'object') return null;
  const utilization = numericOrNull(w.used_percent, w.utilization, w.percent_used);
  if (utilization == null) return null;
  const result = { utilization };
  // reset_at: unix-epoch seconds (the wham/usage convention)
  if (typeof w.reset_at === 'number' && w.reset_at > 0) {
    result.resets_at = new Date(w.reset_at * 1000).toISOString();
  } else if (typeof w.resets_at === 'string') {
    result.resets_at = w.resets_at;
  } else if (typeof w.reset_after_seconds === 'number') {
    const base = typeof anchorMs === 'number' ? anchorMs : Date.now();
    result.resets_at = new Date(base + w.reset_after_seconds * 1000).toISOString();
  }
  return result;
}

function pickCredits(c) {
  if (!c || typeof c !== 'object') return null;
  // Skip when the user has no credit-based billing — most ChatGPT plans.
  if (c.has_credits === false) return null;
  if (c.unlimited === true) return null;
  const balance = numericOrString(c.balance, c.remaining, c.available);
  if (balance == null) return null;
  return {
    is_enabled: true,
    // No monthly_limit field in wham/usage; show balance only.
    utilization: 0,
    used_credits: null,
    monthly_limit: null,
    currency: c.currency || 'USD',
    _balanceText: typeof c.balance === 'string' ? c.balance : null,
  };
}

function numericOrNull(...candidates) {
  for (const v of candidates) {
    if (typeof v === 'number' && isFinite(v) && v >= 0) return v;
  }
  return null;
}

function numericOrString(...candidates) {
  for (const v of candidates) {
    if (typeof v === 'number' && isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v))) return Number(v);
  }
  return null;
}

// Plan info from the wham response. Confirmed Codex tiers (as of 2026-04):
//   prolite  → Pro 5x   ("Pro Lite" — the cheaper Pro promotional tier)
//   pro      → Pro 20x  (the original Pro tier)
//   plus, business, enterprise, edu, team, free
function getCodexPlanInfo(planRaw) {
  const s = (planRaw || '').toString().toLowerCase();
  if (s === 'prolite' || s.includes('pro_5x') || s.includes('pro5x') || s.includes('5x')) {
    return { plan: 'Pro', multiplier: '5x' };
  }
  if (s.includes('20x') || s.includes('pro_20x') || s.includes('pro20x')) {
    return { plan: 'Pro', multiplier: '20x' };
  }
  if (s === 'pro' || s.endsWith('_pro')) return { plan: 'Pro', multiplier: '20x' };
  if (s.includes('enterprise')) return { plan: 'Enterprise', multiplier: null };
  if (s.includes('business')) return { plan: 'Business', multiplier: null };
  if (s.includes('edu')) return { plan: 'Edu', multiplier: null };
  if (s.includes('team')) return { plan: 'Team', multiplier: null };
  if (s.includes('plus')) return { plan: 'Plus', multiplier: null };
  if (s.includes('free')) return { plan: 'Free', multiplier: null };
  return { plan: planRaw ? String(planRaw) : 'Codex', multiplier: null };
}
