# Windows laptop: free crypto paper test

This uses the same workflow as your previous algorithm: code saved locally,
editable in Visual Studio or VS Code, and a Command Prompt window running it.
The editor can be closed. This package uses public Polymarket US data, needs no
account keys, and cannot submit real trades or connect to Robinhood.

## First start

1. Install a free **Node.js LTS Windows Installer (.msi)** from
   https://nodejs.org/en/download if Node is not already installed. Version 22
   or newer is required. No Python, Docker, pip or npm install is needed.
2. Download the **crypto-windows-paper.zip** package linked from the repository's
   main README. Right-click the ZIP and choose **Extract All**. Do not run it
   from inside the compressed ZIP window.
3. Open the extracted folder and double-click **Start Crypto Paper.cmd**.
4. Leave its Command Prompt window open. It opens the dashboard at
   **http://127.0.0.1:8787/crypto.html**. The first collection can take a little
   time. If a browser does not open, double-click **Open Crypto Dashboard.cmd**.
5. Check the local dashboard for a recent snapshot and a healthy collection.
   It aims to start a scan every 20 seconds. The dashboard checks for updates
   every 5 seconds. Under **Collection & model health**, compare the time between
   scan starts with that 20-second target. The laptop view flags data older
   than 90 seconds as overdue.

Double-click **Stop Crypto Paper.cmd** to stop. It asks the running bot to finish
its active collection and save its files; it does not kill Node processes or
touch another algorithm. Wait for the original window to say the bot stopped.
Ctrl+C in that window is another graceful stop option. Avoid closing the window
with X or powering off mid-collection.

## Where the files go

The local paper account starts fresh. Its records are saved under
**%LOCALAPPDATA%\HighTempCryptoPaper** (usually
`C:\Users\your-name\AppData\Local\HighTempCryptoPaper`). You can paste that first
path into File Explorer's address bar. It is separate from your online GitHub
paper test and any Robinhood code. Existing local files are preserved on restart
and when updating the downloaded code. Nothing is automatically pushed online.

Inside that folder, `docs\data\crypto\ledger.json` contains paper trades and
`experiments.json` contains the nine all-market comparisons and the focused accounts below. The dashboard
also exports the main ledger as CSV. Keep the whole folder if backing up results.
`desktop-session.json` is a local control file; do not post or share it.

The server accepts connections only from this laptop at 127.0.0.1. It does not
make your dashboard accessible over your home network. Only the dashboard
assets and four paper-result JSON files are served; other files are unavailable.
Start refuses a second instance on port 8787. If another application already
uses that port, it reports the conflict and leaves that application alone.

The laptop must remain awake and online, as with your previous algorithm.
The screen may turn off. No startup task or Windows setting is changed by these
launchers. Start it again after rebooting. Automatic startup can be added after
the manual paper test is stable.

## Focused paper tests

The dashboard shows **Bitcoin 15-minute entry tests** using the HAR model.
Two use 5¢ and 8¢ minimum estimated edge from the opening. The third uses 5¢
and waits until at least 60 seconds after the contract opens to accept a fresh
signal. Version 0.5.1 adds two accounts starting on the same scan. Both use the
60-second delay and a 5¢ threshold. One uses HAR alone and the other averages
HAR and the midpoint between the best UP bid and ask with equal weights.
Both recheck the signal and simulate buying at the available prices after costs.

**Five-minute forward and inverse tests** follow the original 2¢ HAR signal,
with a matched pair for Bitcoin and a separate pair for Ethereum. Each pair
buys the same quantity at the same time using each side's observed price and
depth. Both accounts must pass the cash and exposure checks. A pair ID in
the download links the two trades. Each account reports its own P&L after
modeled fees and the reserve, drawdown and P&L at an extra 2¢ per contract.

The new rows start empty on the first collection with the updated code. The
original account and nine comparisons keep their history. After upgrading,
check the dashboard footer for version 0.6.0.

## Eight-minute Bitcoin test and wallet paper tracker

Three new $1,000 accounts begin on the same scan. The control checks Bitcoin
15-minute windows after one minute. A second uses the same HAR price and
5¢ minimum net edge after eight minutes. A third waits eight minutes and takes
the lowest probability for the chosen side across HAR, EWMA and the rolling
60-minute baseline. The entry size, confirmation and cost rules match across
all three accounts. The dashboard includes a further 2¢ cost per settled share.

Start Crypto Paper starts a second, independent loop in the same window.
It requests the international public trade feed for @antsaslyku once a second
when responsive, including both maker and taker fills. Slow requests, rate
limits and indexing can delay detection. The first page seeds the session.
Only newly seen 5m/15m BTC, ETH, SOL and XRP fills are tracked. Identical
public rows with the same trade fingerprint are treated as one signal.
The tracker holds the first successful paper purchase in each market to
official settlement. Later buys and wallet sells are logged as skips.
A price qualifies only when the exact token has a fresh, post-detection book
at the wallet price or better with depth for the smaller of 10 shares and
the wallet fill (rounded down to hundredths), meeting market minimums.
The fill must be at most 15 seconds old, the book at most 5 seconds old, and
at least 20 seconds must remain. Costs include the market taker fee and a
1¢ reserve per share. Rebates are excluded. The tracker uses its own $1,000
paper bankroll and $30 open exposure cap. Results include an extra 2¢ stress test.

The local dashboard's **Wallet paper tracker** shows observations, skips,
detection delays, buys and settlement P&L. **Download wallet log** exports
the complete journal. The wallet page is local to this laptop. The public
GitHub dashboard continues to collect the US strategy tests in scheduled bursts.

## Updating or troubleshooting

Stop the bot before replacing code. Extract an updated package and start it
again; data in Local AppData is reused automatically. Do not run two copies
against the same data folder, including through a separate terminal command.

If Windows or the bot was forcibly closed, startup can recover an interrupted
paper lock only when its saved owner matches the previous desktop session and that process
is no longer running. It
preserves saved records. An unknown lock or an apparently active process blocks
startup instead of discarding state. Keep the error text for troubleshooting;
do not delete state files to make it start.

If the dashboard says overdue, inspect the Command Prompt log and internet
connection. If the laptop cannot keep up while your other algorithm is running,
measure the collection gaps before deciding whether to move to a cloud server.
US strategy collection targets a 20-second interval. Authenticated streaming
and live order execution are separate remaining work; this installer does not
activate them.
