import {
  DEFAULT_INPUTS,
  INPUT_BOUNDS,
  SCENARIO_PRESETS,
  SPENDING_POLICIES,
  buildCsvContent,
  computeFeeImpact,
  sanitizeInputs,
} from "./engine.mjs";

const currencyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const compactCurrencyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

const percentFormatter = new Intl.NumberFormat("en-US", {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const THEME_STORAGE_KEY = "endowment-theme";

function safeStorageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

// DOM references
const form = document.getElementById("inputs-form");
const policySelect = document.getElementById("spending-policy");
const smoothingToggle = document.getElementById("smoothing-toggle");
const smoothingWrapper = document.getElementById("smoothing-window-wrapper");
const hybridWeightInput = document.getElementById("hybrid-weight");
const hybridHint = document.getElementById("hybrid-hint");
const clampNotice = document.getElementById("clamp-notice");

const policyPanels = {
  [SPENDING_POLICIES.MOVING_AVERAGE]: document.getElementById("policy-moving-average"),
  [SPENDING_POLICIES.HYBRID]: document.getElementById("policy-hybrid"),
  [SPENDING_POLICIES.CONSTANT_REAL]: document.getElementById("policy-constant-real"),
};

const basisNominalBtn = document.getElementById("basis-nominal");
const basisRealBtn = document.getElementById("basis-real");
const themeToggleBtn = document.getElementById("theme-toggle");
const themeToggleLabel = document.getElementById("theme-toggle-label");
const printBtn = document.getElementById("print-report");
const exportBtn = document.getElementById("export-csv");
const presetButtons = Array.from(document.querySelectorAll("[data-preset]"));

const basisBadges = [
  document.getElementById("summary-basis-badge"),
  document.getElementById("fee-basis-badge"),
  document.getElementById("charts-basis-badge"),
];
const tableBasisSubtitle = document.getElementById("table-basis-subtitle");
const printAssumptions = document.getElementById("print-assumptions");

const summaryFields = {
  finalValue: document.getElementById("final-value"),
  finalValueSub: document.getElementById("final-value-sub"),
  totalDistributions: document.getElementById("total-distributions"),
  totalDistributionsSub: document.getElementById("total-distributions-sub"),
  investmentGrowth: document.getElementById("investment-growth"),
  investmentGrowthSub: document.getElementById("investment-growth-sub"),
  totalAdminFees: document.getElementById("total-admin-fees"),
  totalAdminFeesSub: document.getElementById("total-admin-fees-sub"),
  totalContributions: document.getElementById("total-contributions"),
  totalContributionsSub: document.getElementById("total-contributions-sub"),
  realRetention: document.getElementById("real-retention"),
  realRetentionSub: document.getElementById("real-retention-sub"),
  banner: document.getElementById("sustainability-banner"),
  bannerTitle: document.getElementById("sustainability-title"),
  bannerDetail: document.getElementById("sustainability-detail"),
};

const feeFields = {
  totalCost: document.getElementById("fee-total-cost"),
  multiplierSub: document.getElementById("fee-multiplier-sub"),
  endingLost: document.getElementById("fee-ending-lost"),
  distributionsLost: document.getElementById("fee-distributions-lost"),
  feesPaid: document.getElementById("fees-paid"),
  finalWithFees: document.getElementById("final-with-fees"),
  finalWithoutFees: document.getElementById("final-without-fees"),
};

const breakdownBody = document.getElementById("breakdown-body");
const breakdownFoot = document.getElementById("breakdown-foot");

// Application state
let displayReal = false;
let lastResult = null;
let endowmentChart = null;
let distributionChart = null;
let feeImpactChart = null;

// --- Helpers ---

const fmt = (value) => currencyFormatter.format(Math.round(value));
const fmtCompact = (value) => compactCurrencyFormatter.format(value);

function getNumericInput(id, fallback = 0) {
  const raw = document.getElementById(id).value;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readInputs() {
  const raw = {
    initialGift: getNumericInput("initial-gift", DEFAULT_INPUTS.initialGift),
    annualContribution: getNumericInput(
      "annual-contribution",
      DEFAULT_INPUTS.annualContribution
    ),
    annualReturn:
      getNumericInput("annual-return", DEFAULT_INPUTS.annualReturn * 100) / 100,
    inflationRate:
      getNumericInput("inflation-rate", DEFAULT_INPUTS.inflationRate * 100) / 100,
    spendingRate:
      getNumericInput("spending-rate", DEFAULT_INPUTS.spendingRate * 100) / 100,
    adminFee: getNumericInput("admin-fee", DEFAULT_INPUTS.adminFee * 100) / 100,
    years: getNumericInput("years", DEFAULT_INPUTS.years),
    spendingPolicy: policySelect.value,
    smoothingEnabled: smoothingToggle.checked,
    smoothingWindow: getNumericInput("smoothing-window", DEFAULT_INPUTS.smoothingWindow),
    hybridWeight:
      getNumericInput("hybrid-weight", DEFAULT_INPUTS.hybridWeight * 100) / 100,
    shockYears: getNumericInput("shock-years", DEFAULT_INPUTS.shockYears),
    shockReturn: getNumericInput("shock-return", DEFAULT_INPUTS.shockReturn * 100) / 100,
  };

  const sanitized = sanitizeInputs(raw);

  // Surface a helpful notice if any entered value was clamped to safe bounds
  const clampedFields = [];
  if (raw.years > INPUT_BOUNDS.years.max) {
    clampedFields.push(`Time Horizon capped at ${INPUT_BOUNDS.years.max} years`);
  } else if (raw.years < INPUT_BOUNDS.years.min) {
    clampedFields.push(`Time Horizon set to minimum ${INPUT_BOUNDS.years.min} year`);
  }
  if (
    raw.annualReturn < INPUT_BOUNDS.annualReturn.min ||
    raw.annualReturn > INPUT_BOUNDS.annualReturn.max
  ) {
    clampedFields.push("Annual Return clamped to -50%..+50%");
  }
  if (
    raw.inflationRate < INPUT_BOUNDS.inflationRate.min ||
    raw.inflationRate > INPUT_BOUNDS.inflationRate.max
  ) {
    clampedFields.push("Inflation Rate clamped to -10%..+25%");
  }
  if (
    raw.spendingRate < INPUT_BOUNDS.spendingRate.min ||
    raw.spendingRate > INPUT_BOUNDS.spendingRate.max
  ) {
    clampedFields.push("Spending Rate clamped to 0%..100%");
  }
  if (
    raw.adminFee < INPUT_BOUNDS.adminFee.min ||
    raw.adminFee > INPUT_BOUNDS.adminFee.max
  ) {
    clampedFields.push("Admin Fee clamped to 0%..25%");
  }
  if (
    raw.spendingPolicy === SPENDING_POLICIES.MOVING_AVERAGE &&
    raw.smoothingEnabled &&
    (raw.smoothingWindow < INPUT_BOUNDS.smoothingWindow.min ||
      raw.smoothingWindow > INPUT_BOUNDS.smoothingWindow.max)
  ) {
    clampedFields.push("Smoothing Window clamped to 1..20 quarters");
  }

  if (clampedFields.length > 0) {
    clampNotice.textContent = `Input bounds applied: ${clampedFields.join(" · ")}.`;
    clampNotice.classList.remove("hidden");
  } else {
    clampNotice.textContent = "";
    clampNotice.classList.add("hidden");
  }

  return sanitized;
}

function applyInputsToForm(inputs) {
  document.getElementById("initial-gift").value = inputs.initialGift;
  document.getElementById("annual-contribution").value = inputs.annualContribution;
  document.getElementById("annual-return").value = Number(
    (inputs.annualReturn * 100).toFixed(2)
  );
  document.getElementById("inflation-rate").value = Number(
    (inputs.inflationRate * 100).toFixed(2)
  );
  document.getElementById("spending-rate").value = Number(
    (inputs.spendingRate * 100).toFixed(2)
  );
  document.getElementById("admin-fee").value = Number((inputs.adminFee * 100).toFixed(2));
  document.getElementById("years").value = inputs.years;
  policySelect.value = inputs.spendingPolicy;
  smoothingToggle.checked = inputs.smoothingEnabled;
  document.getElementById("smoothing-window").value = inputs.smoothingWindow;
  hybridWeightInput.value = Math.round(inputs.hybridWeight * 100);
  document.getElementById("shock-years").value = inputs.shockYears;
  document.getElementById("shock-return").value = Number(
    (inputs.shockReturn * 100).toFixed(1)
  );

  syncPolicyControls();
}

function syncPolicyControls() {
  const active = policySelect.value;
  for (const [policy, panel] of Object.entries(policyPanels)) {
    panel.classList.toggle("hidden", policy !== active);
  }
  smoothingWrapper.classList.toggle("hidden", !smoothingToggle.checked);

  const w = Math.min(100, Math.max(0, Math.round(getNumericInput("hybrid-weight", 70))));
  hybridHint.textContent = `${w}% prior-year distribution grown by inflation + ${
    100 - w
  }% target spending rate × current market value.`;
}

function setActivePreset(presetId) {
  presetButtons.forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.preset === presetId);
  });
}

// --- Theme Management ---

function getEffectiveTheme() {
  const stored = safeStorageGet(THEME_STORAGE_KEY);
  if (stored === "light" || stored === "dark") {
    return stored;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyTheme(theme, persist = false) {
  document.documentElement.setAttribute("data-theme", theme);
  const isDark = theme === "dark";
  themeToggleBtn.setAttribute("aria-pressed", String(isDark));
  themeToggleLabel.textContent = isDark ? "Light" : "Dark";
  if (persist) {
    safeStorageSet(THEME_STORAGE_KEY, theme);
  }
}

function readThemeChartTokens() {
  const styles = getComputedStyle(document.documentElement);
  return {
    primary: styles.getPropertyValue("--chart-primary").trim() || "#1d4ed8",
    secondary: styles.getPropertyValue("--chart-secondary").trim() || "#d97706",
    noFee: styles.getPropertyValue("--chart-nofee").trim() || "#059669",
    withFee: styles.getPropertyValue("--chart-withfee").trim() || "#475569",
    ref: styles.getPropertyValue("--chart-ref").trim() || "#94a3b8",
    grid: styles.getPropertyValue("--chart-grid").trim() || "rgba(15,23,42,0.08)",
    tick: styles.getPropertyValue("--chart-tick").trim() || "#475569",
    text: styles.getPropertyValue("--text").trim() || "#0f172a",
  };
}

// --- Rendering ---

function renderBasisLabels() {
  const label = displayReal ? "Real (Today’s $)" : "Nominal Dollars";
  basisBadges.forEach((el) => {
    el.textContent = label;
  });
  tableBasisSubtitle.textContent = `Showing ${label}. CSV export includes both Nominal and Real (Today’s $) columns.`;
  basisNominalBtn.classList.toggle("is-active", !displayReal);
  basisNominalBtn.setAttribute("aria-pressed", String(!displayReal));
  basisRealBtn.classList.toggle("is-active", displayReal);
  basisRealBtn.setAttribute("aria-pressed", String(displayReal));
}

function renderSummary(projection) {
  const { inputs, totals } = projection;

  const finalVal = displayReal ? totals.realFinalValue : totals.finalValue;
  const totalDist = displayReal ? totals.realTotalDistributions : totals.totalDistributions;
  const growth = displayReal ? totals.realInvestmentGrowth : totals.investmentGrowth;
  const fees = displayReal ? totals.realTotalAdminFees : totals.totalAdminFees;
  const subsequentContrib = displayReal
    ? totals.realSubsequentContributions
    : totals.subsequentContributions;
  const totalCapital = displayReal
    ? totals.realTotalCapitalContributed
    : totals.totalCapitalContributed;
  const yr1Dist = displayReal
    ? totals.realFirstYearDistribution
    : totals.firstYearDistribution;
  const yrEndDist = displayReal
    ? totals.realFinalYearDistribution
    : totals.finalYearDistribution;

  summaryFields.finalValue.textContent = fmt(finalVal);
  summaryFields.finalValueSub.textContent = displayReal
    ? `Nominal ending value: ${fmt(totals.finalValue)}`
    : `Today’s dollars: ${fmt(totals.realFinalValue)}`;

  summaryFields.totalDistributions.textContent = fmt(totalDist);
  summaryFields.totalDistributionsSub.textContent = `Yr 1: ${fmt(yr1Dist)} → Yr ${
    inputs.years
  }: ${fmt(yrEndDist)}`;

  summaryFields.investmentGrowth.textContent = fmt(growth);
  summaryFields.investmentGrowth.classList.toggle("val-negative", growth < 0);
  summaryFields.investmentGrowthSub.textContent = displayReal
    ? `Real purchasing-power return (${percentFormatter.format(inputs.inflationRate)} inflation)`
    : `${percentFormatter.format(inputs.annualReturn)} nominal annual return`;

  summaryFields.totalAdminFees.textContent = fmt(fees);
  summaryFields.totalAdminFeesSub.textContent = `${(inputs.adminFee * 100).toFixed(
    2
  )}% annual fee on current AUM`;

  summaryFields.totalContributions.textContent = fmt(totalCapital);
  summaryFields.totalContributionsSub.textContent = `Initial ${fmt(
    totals.initialGift
  )} + ${fmt(subsequentContrib)} added`;

  if (totals.realRetentionRatio === null) {
    summaryFields.realRetention.textContent = "N/A";
    summaryFields.realRetentionSub.textContent = "No initial gift entered";
  } else {
    summaryFields.realRetention.textContent = percentFormatter.format(
      totals.realRetentionRatio
    );
    summaryFields.realRetentionSub.textContent = `Real ending value (${fmt(
      totals.realFinalValue
    )}) vs. initial gift`;
  }

  // Sustainability Status Banner
  const banner = summaryFields.banner;
  banner.classList.remove("status-positive", "status-warning", "status-danger");

  if (totals.depletedYear !== null) {
    banner.classList.add("status-danger");
    summaryFields.bannerTitle.textContent = `Endowment Depleted in Year ${totals.depletedYear}`;
    summaryFields.bannerDetail.textContent =
      "Distributions and fees exhausted available principal; outflows were capped to preserve accounting conservation.";
  } else if (inputs.initialGift > 0 && totals.realFinalValue >= inputs.initialGift) {
    banner.classList.add("status-positive");
    summaryFields.bannerTitle.textContent = "Perpetual — Real Principal Preserved";
    summaryFields.bannerDetail.textContent = `Ends Year ${inputs.years} at ${percentFormatter.format(
      totals.realRetentionRatio
    )} of initial gift purchasing power after ${fmt(totalDist)} in grantmaking.`;
  } else if (inputs.initialGift > 0 && totals.finalValue >= inputs.initialGift) {
    banner.classList.add("status-warning");
    summaryFields.bannerTitle.textContent = "Nominal Growth — Purchasing Power Eroded";
    summaryFields.bannerDetail.textContent = `Nominal value stays above the initial gift, but inflation reduces real principal to ${percentFormatter.format(
      totals.realRetentionRatio
    )} of original purchasing power.`;
  } else if (inputs.initialGift > 0) {
    banner.classList.add("status-danger");
    summaryFields.bannerTitle.textContent = "Principal Declining Over Horizon";
    summaryFields.bannerDetail.textContent = `Projected ending balance falls below the initial gift; consider lowering the spending rate or fee drag.`;
  } else {
    banner.classList.add("status-positive");
    summaryFields.bannerTitle.textContent = "Contribution-Funded Projection";
    summaryFields.bannerDetail.textContent = `Accumulates to ${fmt(finalVal)} over ${
      inputs.years
    } years while distributing ${fmt(totalDist)}.`;
  }
}

function renderFeeImpact(feeAnalysis) {
  const { impact } = feeAnalysis;

  const totalCost = displayReal ? impact.realTotalEconomicCost : impact.totalEconomicCost;
  const endingLost = displayReal ? impact.realEndingBalanceLost : impact.endingBalanceLost;
  const distLost = displayReal ? impact.realDistributionsLost : impact.distributionsLost;
  const feesPaid = displayReal ? impact.realFeesPaid : impact.feesPaid;
  const withVal = displayReal ? impact.realFinalWithFees : impact.finalWithFees;
  const withoutVal = displayReal ? impact.realFinalWithoutFees : impact.finalWithoutFees;
  const mult = displayReal ? impact.realCostMultiplier : impact.costMultiplier;

  feeFields.totalCost.textContent = fmt(totalCost);
  feeFields.multiplierSub.textContent =
    feesPaid > 0
      ? `${mult.toFixed(2)}× direct fees paid (ending value + lost grants)`
      : "No administrative fee configured";

  feeFields.endingLost.textContent = fmt(endingLost);
  feeFields.distributionsLost.textContent = fmt(distLost);
  feeFields.feesPaid.textContent = fmt(feesPaid);
  feeFields.finalWithFees.textContent = fmt(withVal);
  feeFields.finalWithoutFees.textContent = fmt(withoutVal);
}

function renderTable(projection) {
  const { inputs, yearData, totals } = projection;
  const fragment = document.createDocumentFragment();

  for (const y of yearData) {
    const start = displayReal ? y.realStartingBalance : y.startingBalance;
    const contrib = displayReal ? y.realContributions : y.contributions;
    const dist = displayReal ? y.realDistributions : y.distributions;
    const fee = displayReal ? y.realAdminFees : y.adminFees;
    const growth = displayReal ? y.realInvestmentGrowth : y.investmentGrowth;
    const end = displayReal ? y.realEndingBalance : y.endingBalance;

    const row = document.createElement("tr");
    if (inputs.shockYears > 0 && y.year <= inputs.shockYears) {
      row.classList.add("row-shock");
    } else if (y.wasCapped) {
      row.classList.add("row-capped");
    }

    const cells = [
      String(y.year),
      fmt(start),
      fmt(contrib),
      fmt(dist),
      fmt(fee),
      fmt(growth),
      fmt(end),
    ];

    cells.forEach((text, idx) => {
      const td = document.createElement("td");
      td.textContent = text;
      if (idx === 5 && growth < 0) {
        td.classList.add("val-negative");
      }
      row.appendChild(td);
    });

    fragment.appendChild(row);
  }

  breakdownBody.replaceChildren(fragment);

  // Totals footer row
  const footRow = document.createElement("tr");
  const totalContrib = displayReal
    ? totals.realSubsequentContributions
    : totals.subsequentContributions;
  const totalDist = displayReal ? totals.realTotalDistributions : totals.totalDistributions;
  const totalFees = displayReal ? totals.realTotalAdminFees : totals.totalAdminFees;
  const totalGrowth = displayReal ? totals.realInvestmentGrowth : totals.investmentGrowth;
  const finalVal = displayReal ? totals.realFinalValue : totals.finalValue;

  const footCells = [
    `Totals (${inputs.years} yr)`,
    `Init: ${fmt(totals.initialGift)}`,
    fmt(totalContrib),
    fmt(totalDist),
    fmt(totalFees),
    fmt(totalGrowth),
    fmt(finalVal),
  ];

  footCells.forEach((text, idx) => {
    const td = document.createElement("td");
    td.textContent = text;
    if (idx === 5 && totalGrowth < 0) {
      td.classList.add("val-negative");
    }
    footRow.appendChild(td);
  });

  breakdownFoot.replaceChildren(footRow);
}

function renderPrintAssumptions(projection) {
  const { inputs } = projection;
  const policyText =
    inputs.spendingPolicy === SPENDING_POLICIES.MOVING_AVERAGE
      ? inputs.smoothingEnabled
        ? `Moving Average (${inputs.smoothingWindow}Q)`
        : "Moving Average (No Smoothing)"
      : inputs.spendingPolicy === SPENDING_POLICIES.HYBRID
      ? `Hybrid (${Math.round(inputs.hybridWeight * 100)}/${Math.round(
          (1 - inputs.hybridWeight) * 100
        )})`
      : "Constant Real Dollar";

  const items = [
    ["Dollar Basis", displayReal ? "Real (Today’s $)" : "Nominal ($)"],
    ["Initial Gift", fmt(inputs.initialGift)],
    ["Annual Contribution", fmt(inputs.annualContribution)],
    ["Expected Return", `${(inputs.annualReturn * 100).toFixed(2)}%`],
    ["Inflation Rate", `${(inputs.inflationRate * 100).toFixed(2)}%`],
    ["Spending Rate", `${(inputs.spendingRate * 100).toFixed(2)}%`],
    ["Admin Fee (AUM)", `${(inputs.adminFee * 100).toFixed(2)}%`],
    ["Horizon / Policy", `${inputs.years} yrs · ${policyText}`],
  ];

  if (inputs.shockYears > 0) {
    items.push([
      "Early Shock",
      `${(inputs.shockReturn * 100).toFixed(1)}% for Yr 1–${inputs.shockYears}`,
    ]);
  }

  printAssumptions.innerHTML = "";
  const title = document.createElement("h2");
  title.textContent = "Projection Assumptions";
  title.style.margin = "0 0 8pt";
  title.style.fontSize = "11pt";
  printAssumptions.appendChild(title);

  const grid = document.createElement("div");
  grid.className = "print-assumptions-grid";
  for (const [k, v] of items) {
    const item = document.createElement("div");
    item.className = "print-assumptions-item";
    const strong = document.createElement("strong");
    strong.textContent = k;
    const span = document.createElement("span");
    span.textContent = v;
    item.append(strong, span);
    grid.appendChild(item);
  }
  printAssumptions.appendChild(grid);
}

// --- Charts (with Graceful Offline Fallback) ---

function showChartFallback(containerId, message) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.innerHTML = "";
  const notice = document.createElement("div");
  notice.className = "chart-fallback";
  notice.setAttribute("role", "status");
  notice.textContent = message;
  container.appendChild(notice);
}

function buildChartOptions(tokens, years) {
  const showPoints = years <= 25;
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: {
      mode: "index",
      intersect: false,
    },
    elements: {
      point: {
        radius: showPoints ? 3 : 0,
        hoverRadius: 5,
        hitRadius: 10,
      },
      line: {
        borderWidth: 2.25,
        tension: 0.18,
      },
    },
    plugins: {
      legend: {
        display: true,
        labels: {
          color: tokens.text,
          usePointStyle: true,
          boxWidth: 8,
          padding: 16,
          font: { size: 12, weight: "600" },
        },
      },
      tooltip: {
        padding: 10,
        callbacks: {
          label: (ctx) => `${ctx.dataset.label}: ${fmt(ctx.parsed.y)}`,
        },
      },
    },
    scales: {
      x: {
        ticks: {
          color: tokens.tick,
          maxTicksLimit: 10,
        },
        grid: {
          display: false,
        },
      },
      y: {
        beginAtZero: true,
        ticks: {
          color: tokens.tick,
          callback: (value) => fmtCompact(value),
        },
        grid: {
          color: tokens.grid,
        },
      },
    },
  };
}

function renderCharts(feeAnalysis) {
  if (typeof window.Chart !== "function") {
    const fallbackMsg =
      "Interactive charts are unavailable offline (Chart.js CDN could not load). All calculations, tables, and CSV exports remain fully functional.";
    showChartFallback("fee-impact-chart-container", fallbackMsg);
    showChartFallback("endowment-chart-container", fallbackMsg);
    showChartFallback("distribution-chart-container", fallbackMsg);
    return;
  }

  const { withFees, withoutFees } = feeAnalysis;
  const years = withFees.inputs.years;
  const labels = withFees.yearData.map((y) => `Yr ${y.year}`);
  const tokens = readThemeChartTokens();
  const baseOptions = buildChartOptions(tokens, years);

  const endowmentSeries = withFees.yearData.map((y) =>
    displayReal ? y.realEndingBalance : y.endingBalance
  );
  const distributionSeries = withFees.yearData.map((y) =>
    displayReal ? y.realDistributions : y.distributions
  );
  const withoutFeeSeries = withoutFees.yearData.map((y) =>
    displayReal ? y.realEndingBalance : y.endingBalance
  );

  const basisTag = displayReal ? "Real" : "Nominal";

  if (endowmentChart) endowmentChart.destroy();
  if (distributionChart) distributionChart.destroy();
  if (feeImpactChart) feeImpactChart.destroy();

  const endowmentDatasets = [
    {
      label: `Endowment Value (${basisTag})`,
      data: endowmentSeries,
      borderColor: tokens.primary,
      backgroundColor: tokens.primary,
      fill: false,
    },
  ];

  if (withFees.inputs.initialGift > 0) {
    endowmentDatasets.push({
      label: "Initial Gift Benchmark",
      data: labels.map(() => withFees.inputs.initialGift),
      borderColor: tokens.ref,
      backgroundColor: tokens.ref,
      borderDash: [6, 5],
      borderWidth: 1.5,
      pointRadius: 0,
      pointHoverRadius: 0,
      fill: false,
    });
  }

  endowmentChart = new window.Chart(document.getElementById("endowment-chart"), {
    type: "line",
    data: { labels, datasets: endowmentDatasets },
    options: baseOptions,
  });

  distributionChart = new window.Chart(document.getElementById("distribution-chart"), {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: `Annual Distributions (${basisTag})`,
          data: distributionSeries,
          borderColor: tokens.secondary,
          backgroundColor: tokens.secondary,
          fill: false,
        },
      ],
    },
    options: baseOptions,
  });

  feeImpactChart = new window.Chart(document.getElementById("fee-impact-chart"), {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: `Without Fees (${basisTag})`,
          data: withoutFeeSeries,
          borderColor: tokens.noFee,
          backgroundColor: tokens.noFee,
          fill: false,
        },
        {
          label: `With Fees (${basisTag})`,
          data: endowmentSeries,
          borderColor: tokens.withFee,
          backgroundColor: tokens.withFee,
          fill: false,
        },
      ],
    },
    options: baseOptions,
  });
}

function renderAll() {
  if (!lastResult) return;
  renderBasisLabels();
  renderSummary(lastResult.withFees);
  renderFeeImpact(lastResult);
  renderTable(lastResult.withFees);
  renderPrintAssumptions(lastResult.withFees);
  renderCharts(lastResult);
}

function runProjection() {
  const inputs = readInputs();
  lastResult = computeFeeImpact(inputs);
  renderAll();
}

// --- CSV Export ---

function exportCSV() {
  if (!lastResult) {
    runProjection();
  }
  const csvContent = buildCsvContent(lastResult.withFees);
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `endowment-projection-${lastResult.withFees.inputs.spendingPolicy}-${lastResult.withFees.inputs.years}yr.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- Events ---

function debounce(fn, delay = 200) {
  let timer;
  return (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), delay);
  };
}

const debouncedRun = debounce(runProjection, 180);

form.addEventListener("submit", (event) => {
  event.preventDefault();
  runProjection();
});

form.addEventListener("input", (event) => {
  if (event.target?.matches("input, select")) {
    setActivePreset(null);
    if (event.target === hybridWeightInput) {
      syncPolicyControls();
    }
    debouncedRun();
  }
});

form.addEventListener("change", (event) => {
  if (event.target?.matches("input, select")) {
    setActivePreset(null);
    syncPolicyControls();
    runProjection();
  }
});

presetButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    const preset = SCENARIO_PRESETS[btn.dataset.preset];
    if (!preset) return;
    applyInputsToForm(preset.inputs);
    setActivePreset(preset.id);
    runProjection();
  });
});

basisNominalBtn.addEventListener("click", () => {
  if (!displayReal) return;
  displayReal = false;
  renderAll();
});

basisRealBtn.addEventListener("click", () => {
  if (displayReal) return;
  displayReal = true;
  renderAll();
});

themeToggleBtn.addEventListener("click", () => {
  const next = getEffectiveTheme() === "dark" ? "light" : "dark";
  applyTheme(next, true);
  if (lastResult) {
    renderCharts(lastResult);
  }
});

window
  .matchMedia("(prefers-color-scheme: dark)")
  .addEventListener("change", () => {
    if (!safeStorageGet(THEME_STORAGE_KEY)) {
      applyTheme(getEffectiveTheme(), false);
      if (lastResult) {
        renderCharts(lastResult);
      }
    }
  });

exportBtn.addEventListener("click", exportCSV);
printBtn.addEventListener("click", () => window.print());

// --- Init ---
applyTheme(getEffectiveTheme(), false);
syncPolicyControls();
runProjection();
