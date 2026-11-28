# Crypto research worker and $50 execution foundation

For the free Windows laptop test, use [the Windows guide](../../README-WINDOWS.md)
and the root start/stop/dashboard shortcuts. That launcher uses a separate local
paper account and does not replace or publish the GitHub collector's state.

The code lives in `dawienhold/hightemp`. Public GitHub Pages serves research
results. A continuously running private process will eventually execute trades.
This version **cannot submit real orders**: the network adapter rejects order
placement, modification, cancellation and withdrawals, and configuration only
accepts `PREVIEW_ONLY`. There is no account key or live execution workflow here.

## What starts with this update

- The existing 2-cent HAR paper ledger keeps its history. New entries use an API
  fee policy and a freshly fetched index before the later book is evaluated.
- Nine new prospective comparison accounts test HAR, EWMA and the 60-minute
  variance baseline at 2-, 5- and 8-cent minimum gross edges. They start empty;
  no historical trade is backfilled. Each account has its own $1,000 paper
  bankroll and $30 aggregate exposure limit. Their returns are correlated and
  cannot be summed into a portfolio return. Model/threshold selection is manual.
- Each GitHub collection job samples approximately every 20 seconds for three
  minutes after it starts. Scheduling delays and skipped windows still occur;
  GitHub Actions is a fallback, not the final continuous host. The website
  refreshes the published archive rather than displaying a live execution feed.
- New trades record the fee-policy ID, gross fee, projected rebate and a 0.11
  coefficient stress cost. Original fees and results remain unchanged.

## Run continuously

No additional packages or data accounts are required. Node 22 is the deployment
target. `npm run crypto:worker` runs continuously; SIGTERM/SIGINT finishes the
active collection then stops. The loop never overlaps collections and backs off
on failures. Minute-history and discovery responses can be cached for 30 seconds;
books and second-level reference prices are always fetched again.

Run `node scripts/crypto/runner.js --duration-seconds 180 --interval-seconds 20`
for a bounded session. `CRYPTO_DATA_ROOT` selects the persistent directory; the
worker writes `docs/data/crypto/` underneath it. Keep one writer per data root.
Use a durable volume, not an ephemeral server filesystem. Do not run two copies
against the same state. Container health checks report failed, degraded or
overdue data; configure the host to alert and restart on failures.

Two deployment templates are provided: `Dockerfile` and `crypto-paper.service`.
Build the container from the repository root with
`docker build -f deploy/crypto/Dockerfile -t crypto-paper .`, then mount a
writable persistent volume at `/data`. The container runs as the unprivileged
`node` user. For systemd, provision an unprivileged `crypto-paper` user, install
the checkout at `/opt/hightemp`, verify the Node binary path and install the
service. These are templates; **no external host has been provisioned**.

Before switching the writer from GitHub to the host, stop the GitHub collector,
copy the complete paper state and archives, then start exactly one host worker.
Do not let two hosts trade independently or overwrite each other's ledgers.
Publishing host research snapshots back to Pages is a separate integration still
to configure. Private account balances, execution journals and credentials must
never be copied to the public archive.

## Fee policy

Reviewed November 28, 2026 against https://docs.polymarket.us/fees.
The current API coefficient is 0.0695; the advertised rebate is 70% through
December 31, 2026. The policy expires at January 1, 2027, 00:00 Eastern.
Gross fees gate entry and consume cash. Rebates are projected separately and
never treated as available funds. Paper fills use the exchange's cumulative taker fee cap, rounded to the nearest
cent with ties to even. Level 2 books aggregate resting orders at each price.
Individual fill rounding can reduce the final fee below that cap.
After expiration, paper entries use a conservative 0.11 coefficient with no
rebate. This is a stress assumption, not a prediction of the future schedule.
Live preflight refuses an expired/unreviewed fee schedule.

## $50 pilot foundation

`scripts/crypto-live/config.json` fixes a $50 allocation, $1 maximum order cost
including gross fees and reserve, $3 combined unsettled/reserved exposure, and
a $5 Eastern-calendar-day loss budget. The loss test includes both today's
gross realized losses and outstanding worst-case losses. Profits and projected
rebates do not replenish that loss budget. No leverage or automatic top-up.

`risk.js` builds IOC limit-order plans with the most conservative of the three
model probabilities. It requires verified market increments, current windows,
at least 30 seconds remaining, a five-second-or-newer snapshot and two-second-or-
newer quotes, index and forecasts. An expired source or missing sample blocks
the proposal. There is no demonstrated statistical edge in these defaults.

`adapter.js` signs Polymarket US requests with Ed25519. It currently supports
account reads and v1 previews only. The preview adapter translates a v2 IOC plan
into the wrapped v1 request with its buy intent and numeric quantity. v2 plans use YES-book prices: UP is BID,
DOWN is ASK at `1 - down price`. The submission function always throws.
No automatic retry is implemented. Never send an order with a new idempotency
key after an ambiguous placement outcome.

`journal.js` persists order reservations with an fsync before a future network
submission. One deterministic key per market and a single-writer lock prevent
duplicate intent. Unknown outcomes reserve their full cost and block new orders.
Working orders reserve their full cost. A confirmed fill or cancellation carries
only the actual filled cost through settlement. Reconciliation uses cumulative fill quantity and actual total cost
including collected fees. Malformed/truncated journals fail closed; they are
never silently reset. A writer lock left after a crash requires verifying no
worker is active and reconciling the account before manually removing it.

`npm run crypto:preflight` inspects the current public snapshot offline and
reports readiness without contacting an account. Stale data will block plans.
It reports credential presence only, never values. Missing account verification
always leaves readiness false. Local generated runtime files belong in
`.runtime/` or the host volume, both outside the public research directory.

## Remaining work before any real trade

1. Select and connect an always-on host with durable storage; verify continuous
   paper collection and safe snapshot publication. Existing hardware is suitable
   if it stays on and connected; no paid hosting is assumed.
2. The account owner verifies their Polymarket US account and market availability,
   funds the desired $50 allocation, and creates keys at
   https://polymarket.us/developer. Put keys in the host's secret store/environment.
   Never put them in source, GitHub Pages, issue bodies or browser JavaScript.
3. Implement account-response normalization with pagination and the private
   execution stream. Reconcile all positions, open orders and fills at startup
   and after reconnects. A first-page account response is never a complete view.
   The read adapter is only a transport foundation; it does not normalize an
   account or certify a `reconciled` snapshot.
4. Implement the disabled IOC submission loop, including the automatic-order
   indicator where the selected API requires it, fresh price and book reads
   immediately before submission, correct `Idempotency-Key` handling, and actual
   execution fee accounting. Persist a reservation before the first send; any
   uncertain response blocks new entries until reconciled. Preview is not a fill.
5. Validate authentication, previews, reconnect/restart and partial-fill handling.
   Activate the capped pilot explicitly only after those checks. This update
   deliberately does not activate real-money trading or claim an account test.

Official references: [authentication](https://docs.polymarket.us/api-reference/authentication),
[orders](https://docs.polymarket.us/api-reference/orders/overview),
[portfolio](https://docs.polymarket.us/api-reference/portfolio/overview),
[crypto settlement](https://docs.polymarket.us/trader-guide/crypto-schema).

## Verification

Run `npm run test:crypto`. Tests cover both the original research collector and
the new fee, comparison, refreshed-price, runtime, signing, risk and durable
journal behavior. The tests use deterministic fixtures and never place orders.
