# Codex Usage Monitor

Chrome extension that monitors your OpenAI Codex CLI usage limits from the browser toolbar — color-coded progress bars for the 5-hour and weekly windows, refreshed in the background every 5 minutes.

A near-fork of [claude-usage-extension](../claude-usage-extension) with the data layer rewired to the same `chatgpt.com/backend-api/wham/usage` endpoint that the Codex CLI itself polls.

## What it shows

- **Today** — catch-up budget needed to hit a flat 7-day pace, plus a workday-time progress bar (configurable timezone and hours).
- **5 Hour Limit** — primary rolling window utilization with reset countdown.
- **Weekly Limit** — secondary 7-day window with tickmarks dividing the bar into seven equal sections.
- **Code Review** (when present in your plan) — remaining code-review budget.
- **Credits** (Business/Enterprise) — balance vs monthly limit.
- **Week Overview** — 7 columns, each capped at one day's budget, filled left-to-right by cumulative usage. Overflow into past-today columns indicates ahead of pace.
- **Plan badge** — Plus / Pro 5x / Pro 20x / Business / Enterprise / Edu.
- **Toolbar badge** — current utilization percentage of a chosen metric, colored green / yellow / orange / red.

## Install

1. Clone or download this repo.
2. Visit `chrome://extensions/`, enable Developer mode, click "Load unpacked", and select the `codex-usage-extension/` folder.
3. Click the toolbar icon. The first time, you'll see an onboarding card asking for your `auth.json`.
4. In a terminal:
   ```sh
   cat ~/.codex/auth.json
   ```
5. Paste the entire JSON output into the textarea and click "Save token". The extension extracts the OAuth `access_token` and `account_id` and stores both in `chrome.storage.local` (local to your machine — nothing leaves your browser except calls to chatgpt.com).

That's the same OAuth Bearer token the Codex CLI uses to call `wham/usage` every 60 seconds. There's no account-API or web-cookie path — the endpoint requires a Bearer.

## Auth and privacy

- Stored in `chrome.storage.local` only. No backend, no analytics, no telemetry.
- Talks only to `https://chatgpt.com/backend-api/wham/usage`.
- Token refresh is **not** implemented yet — when your token expires (Codex CLI refreshes after 8 days), re-paste auth.json. The badge will switch to a red `!` and the popup will prompt you.
- Clear the token at any time via the gear icon → "Clear stored token".

## Color thresholds

| Utilization | Color   |
|-------------|---------|
| < 40%       | Green   |
| 40–60%      | Yellow  |
| 60–80%      | Orange  |
| ≥ 80%       | Red     |

## Configure

Open the gear icon at the bottom of the popup:

- **Badge metric** — which limit to surface in the toolbar badge (5h, weekly, code review, credits, or none).
- **Workday** — start, end, and timezone. Drives the "Today" panel's time-released catch-up budget gauge.
- **Auth** — clear the stored token.

## Development

No build step. Plain HTML / vanilla JS / CSS, MV3 service worker.

```
codex-usage-extension/
├── manifest.json
├── background.js     # service worker: 5-min alarm, badge updates
├── shared.js         # constants, fetchWithTimeout, auth helpers, wham→usage adapter
├── popup.html
├── popup.js
├── popup.css
└── icons/            # icon.svg + 16/48/128 PNGs
```

To iterate:
- Popup changes: close and reopen the popup.
- Background changes: click the refresh icon on the extension card in `chrome://extensions/`.
- Manifest changes: click "Update" or remove and re-add the unpacked extension.

## Known unknowns

The exact JSON shape returned by `wham/usage` isn't publicly documented. The adapter in `shared.js` handles two plausible layouts:

- Flat (`primary_used_percent`, `primary_reset_after_seconds`, `secondary_*`)
- Nested (`primary: { utilization, resets_at }`)

If your popup shows "Got response but no recognized usage fields", open the service worker DevTools console — the raw response is logged with `[CodexUsage] raw wham/usage response:`. Send that shape to the maintainer (or PR a fix to `mapWhamResponseToUsage`).

## Out of scope (for now)

- OAuth token refresh — would require host permission for the auth endpoint and storing the refresh token.
- Local JSONL ingestion from `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` — Chrome extensions can't read disk without a native helper.
- Codex web dashboard scraping (`chatgpt.com/codex/settings/usage`) for code-review % and credits-history table.
- Chrome Web Store packaging.

## License

MIT.
