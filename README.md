# Endowment Distribution Calculator

A zero-build, institutional-grade web calculator for modeling charitable endowment distributions, long-term sustainability, inflation-adjusted purchasing power, sequence-of-returns stress tests, and administrative fee drag.

**Live App:** [austinwilkerson.github.io/Endowment-Distribution-Calculator](https://austinwilkerson.github.io/Endowment-Distribution-Calculator/)

---

## Key Capabilities

- **Three Institutional Spending Policies**
  - **Moving Average (% of Market Value):** Configurable trailing smoothing window (1–20 quarters, default 12 quarters) or unsmoothed current market value.
  - **Hybrid (Yale / Stanford Rule):** Weighted blend of inflation-adjusted prior-year distributions (default 70%) and target spending rate × current market value (default 30%).
  - **Constant Real Dollar:** Sets Year 1 grantmaking to `spendingRate × initialGift` and grows target distributions by inflation each year to preserve grant purchasing power.
- **Inflation & Real Purchasing Power Modeling**
  - Toggle seamlessly between **Nominal ($)** and **Real (Today's $)** across summary KPIs, fee impact cards, all charts, and the year-by-year schedule.
  - Automatic sustainability indicator classifying projections as *Real Principal Preserved*, *Nominal Growth (Purchasing Power Eroded)*, *Principal Declining*, or *Depleted in Year X*.
- **Full Administrative Fee Impact Analysis**
  - Quantifies **Direct Admin Fees Paid**, **Ending Balance Lost to Fees**, **Cumulative Charitable Distributions Lost to Fees**, and **Total Economic Cost of Fees** (ending value lost + foregone grantmaking).
- **Scenario Stress Testing**
  - Built-in presets (*Baseline 8.4%*, *Conservative 5.5%*, *High Inflation 5%*, *Early Drawdown -25% Yr 1–2*) plus customizable negative returns (`-50%` to `+50%`) and early-year market shocks.
- **Board-Ready Export & Accessibility**
  - RFC-4180 CSV export containing both Nominal and Real columns alongside active policy metadata.
  - Print / Board Packet stylesheet (`@media print`), Light & Dark mode (`prefers-color-scheme` + persistent toggle), sticky table headers, WCAG AA contrast, and graceful offline fallback if Chart.js CDN is unreachable.

---

## Financial Model & Formulas

All financial logic lives in the pure, zero-dependency ES module [`engine.mjs`](engine.mjs).

### Quarterly Accounting Order

For each quarter $q$ ($1 \dots 4N$):

1. **Beginning Balance:** Prior quarter-end balance (`initialGift` in Q1).
2. **Quarterly Contribution:** `annualContribution / 4` added to invested principal.
3. **Investment Return (Effective Quarterly Compounding):**
   $$r_q = (1 + r_{\text{annual}})^{0.25} - 1$$
   Supports negative annual returns (e.g., `-25%` or `-50%`) and optional early-year shock periods (`shockYears`, `shockReturn`).
4. **Administrative Fee (Current AUM Basis):**
   $$\text{targetFee}_q = \text{postGrowthBalance}_q \times \frac{\text{adminFee}}{4}$$
   Administrative fees are always assessed on **current post-growth AUM**, decoupled from any lagged spending smoothing window.
5. **Target Distribution (`spendingRate / 4`):**
   - *Moving Average:* $\text{spendingBase}_q \times (\text{spendingRate} / 4)$, where $\text{spendingBase}_q$ is the mean of up to $W$ prior quarter-end market values (or current post-growth AUM when smoothing is off or $W = 1$).
   - *Hybrid (Yale / Stanford):* For Year $y \ge 2$:
     $$w \cdot \frac{\text{PriorYearDist} \cdot (1 + \pi)}{4} + (1 - w) \cdot \left(\text{postGrowthBalance}_q \cdot \frac{\text{spendingRate}}{4}\right)$$
     Year 1 uses $\text{postGrowthBalance}_q \cdot (\text{spendingRate} / 4)$.
   - *Constant Real Dollar:* $\dfrac{\text{spendingRate} \cdot \text{initialBase} \cdot (1 + \pi)^{y - 1}}{4}$.
6. **Conservation of Money Clamp:**
   Total outflows never exceed available post-growth balance. Contractual administrative fees are settled first up to `postGrowthBalance`, and distributions are capped at the remaining balance:
   $$\text{Start} + \text{Contributions} + \text{Investment Growth} - \text{Distributions} - \text{Admin Fees} = \text{End}$$
   This identity holds strictly on every quarter, every year, and across the full horizon in both Nominal and Real dollars.

### Real (Today's Dollars) Deflation

Balances and cash flows at quarter $q$ are deflated by $(1 + \pi)^{q / 4}$, and real investment growth is reconciled directly to net purchasing-power change:

$$\text{realGrowth}_q = (\text{realEnd}_q - \text{realStart}_q) - \text{realContribution}_q + \text{realDistribution}_q + \text{realFee}_q$$

When nominal return equals inflation with zero outflows, real investment growth is identically `0` and real purchasing power stays constant at `100%`.

### Input Safety Bounds

| Parameter | Allowed Range |
| --- | --- |
| Initial Gift / Annual Contribution | `$0` – `$1,000,000,000,000,000` |
| Expected Annual Return | `-50%` to `+50%` |
| Expected Inflation Rate | `-10%` to `+25%` |
| Annual Spending Rate | `0%` to `100%` |
| Administrative Fee | `0%` to `25%` |
| Time Horizon | `1` to `150` years |
| Trailing Smoothing Window | `1` to `20` quarters |
| Early Shock Duration / Return | `0`–`10` years, `-50%` to `+50%` |

---

## Local Development & Testing

Because the app uses standard ES modules (`<script type="module" src="app.js">`), serve the repository root over any static local HTTP server:

```bash
# Start a local static server
python3 -m http.server 8000
# Open http://localhost:8000
```

Run the built-in Node.js test suite (Node 20+ required, zero external dependencies):

```bash
node --check engine.mjs app.js tests/engine.test.mjs
node --test
```

---

## Project Structure

- `index.html` — Semantic application layout with SRI-pinned Chart.js v4.4.9
- `styles.css` — Institutional design system, Light/Dark mode, sticky tables, and `@media print` board packet layout
- `engine.mjs` — Pure ES module financial calculation engine and CSV builder
- `app.js` — Reactive UI controller, Chart.js rendering with offline fallback, theme & dollar-basis state
- `tests/engine.test.mjs` — Comprehensive `node:test` unit suite verifying conservation of money, fee mechanics, spending policies, inflation deflation, and input bounds
- `.github/workflows/checks.yml` — Continuous integration running syntax checks and `node --test`

## License

[MIT](LICENSE)
