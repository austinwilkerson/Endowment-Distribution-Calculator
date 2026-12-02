/**
 * Endowment Distribution Calculator — Financial Engine (v2.0)
 *
 * Pure, zero-dependency ES module implementing quarterly endowment projections
 * with strict conservation-of-money accounting, current-AUM fee calculation,
 * multiple institutional spending policies, inflation-adjusted (real) metrics,
 * and optional early-year market shock stress testing.
 *
 * Quarterly Accounting Order (for each quarter q):
 *   1. Begin balance (prior quarter ending balance; initialGift at Q1).
 *   2. Add quarterly contribution (annualContribution / 4).
 *   3. Accrue quarterly investment return on invested balance using effective
 *      quarterly compounding: rq = (1 + r_annual)^0.25 - 1.
 *   4. Charge contractual administrative fee on current post-growth AUM:
 *      targetAdminFee = postGrowthBalance * (adminFee / 4).
 *   5. Compute target quarterly distribution according to the active spending policy:
 *      - moving-average: trailing average of up to W prior quarter-end market values
 *        (or current post-growth AUM when smoothing is off / W = 1) * (spendingRate / 4).
 *      - hybrid (Yale/Stanford): w * (priorYearActualDist * (1 + inflation) / 4)
 *        + (1 - w) * (postGrowthBalance * spendingRate / 4).
 *        (Year 1 uses postGrowthBalance * spendingRate / 4.)
 *      - constant-real: (spendingRate * initialBase) * (1 + inflation)^(year - 1) / 4.
 *   6. Conservation of Money Clamp:
 *      Total outflows never exceed available post-growth balance. Contractual admin
 *      fee is settled first up to postGrowthBalance; distribution is capped at the
 *      remaining balance. Thus:
 *        beginBalance + contribution + investmentGrowth - distribution - adminFee === endBalance
 *      holds exactly (within floating-point epsilon) on every quarter and year.
 */

export const SPENDING_POLICIES = Object.freeze({
  MOVING_AVERAGE: "moving-average",
  HYBRID: "hybrid",
  CONSTANT_REAL: "constant-real",
});

export const INPUT_BOUNDS = Object.freeze({
  initialGift: { min: 0, max: 1e15 },
  annualContribution: { min: 0, max: 1e15 },
  annualReturn: { min: -0.5, max: 0.5 },
  inflationRate: { min: -0.1, max: 0.25 },
  spendingRate: { min: 0, max: 1.0 },
  adminFee: { min: 0, max: 0.25 },
  years: { min: 1, max: 150 },
  smoothingWindow: { min: 1, max: 20 },
  hybridWeight: { min: 0, max: 1 },
  shockYears: { min: 0, max: 10 },
  shockReturn: { min: -0.5, max: 0.5 },
});

export const DEFAULT_INPUTS = Object.freeze({
  initialGift: 10_000_000,
  annualContribution: 0,
  annualReturn: 0.084,
  inflationRate: 0.025,
  spendingRate: 0.035,
  adminFee: 0.0044,
  years: 100,
  spendingPolicy: SPENDING_POLICIES.MOVING_AVERAGE,
  smoothingEnabled: true,
  smoothingWindow: 12,
  hybridWeight: 0.7,
  shockYears: 0,
  shockReturn: -0.25,
});

export const SCENARIO_PRESETS = Object.freeze({
  baseline: {
    id: "baseline",
    label: "Baseline (8.4%)",
    description: "Long-term institutional growth baseline with 12-quarter smoothing.",
    inputs: {
      ...DEFAULT_INPUTS,
    },
  },
  conservative: {
    id: "conservative",
    label: "Conservative (5.5%)",
    description: "Lower expected return with Yale/Stanford 70/30 hybrid spending rule.",
    inputs: {
      initialGift: 10_000_000,
      annualContribution: 0,
      annualReturn: 0.055,
      inflationRate: 0.025,
      spendingRate: 0.04,
      adminFee: 0.005,
      years: 50,
      spendingPolicy: SPENDING_POLICIES.HYBRID,
      smoothingEnabled: true,
      smoothingWindow: 12,
      hybridWeight: 0.7,
      shockYears: 0,
      shockReturn: -0.25,
    },
  },
  highInflation: {
    id: "highInflation",
    label: "High Inflation (5%)",
    description: "Sustained 5% inflation stress test under Constant Real Dollar spending.",
    inputs: {
      initialGift: 10_000_000,
      annualContribution: 0,
      annualReturn: 0.075,
      inflationRate: 0.05,
      spendingRate: 0.045,
      adminFee: 0.0044,
      years: 50,
      spendingPolicy: SPENDING_POLICIES.CONSTANT_REAL,
      smoothingEnabled: true,
      smoothingWindow: 12,
      hybridWeight: 0.7,
      shockYears: 0,
      shockReturn: -0.25,
    },
  },
  earlyDrawdown: {
    id: "earlyDrawdown",
    label: "Early Drawdown (-25% Yr 1–2)",
    description: "Sequence-of-returns stress test with -25% annual returns in Years 1–2.",
    inputs: {
      initialGift: 10_000_000,
      annualContribution: 0,
      annualReturn: 0.075,
      inflationRate: 0.025,
      spendingRate: 0.045,
      adminFee: 0.0044,
      years: 30,
      spendingPolicy: SPENDING_POLICIES.MOVING_AVERAGE,
      smoothingEnabled: true,
      smoothingWindow: 12,
      hybridWeight: 0.7,
      shockYears: 2,
      shockReturn: -0.25,
    },
  },
});

const VALID_POLICIES = new Set(Object.values(SPENDING_POLICIES));

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, num));
}

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

/**
 * Sanitize and safely clamp raw projection inputs to prevent invalid states,
 * NaN propagation, or runaway loops.
 */
export function sanitizeInputs(raw = {}) {
  const years = clampInt(
    raw.years,
    INPUT_BOUNDS.years.min,
    INPUT_BOUNDS.years.max,
    DEFAULT_INPUTS.years
  );

  const policy = VALID_POLICIES.has(raw.spendingPolicy)
    ? raw.spendingPolicy
    : DEFAULT_INPUTS.spendingPolicy;

  const smoothingEnabled =
    typeof raw.smoothingEnabled === "boolean"
      ? raw.smoothingEnabled
      : DEFAULT_INPUTS.smoothingEnabled;

  const smoothingWindow = clampInt(
    raw.smoothingWindow,
    INPUT_BOUNDS.smoothingWindow.min,
    INPUT_BOUNDS.smoothingWindow.max,
    DEFAULT_INPUTS.smoothingWindow
  );

  const shockYears = Math.min(
    years,
    clampInt(
      raw.shockYears,
      INPUT_BOUNDS.shockYears.min,
      INPUT_BOUNDS.shockYears.max,
      DEFAULT_INPUTS.shockYears
    )
  );

  return {
    initialGift: clampNumber(
      raw.initialGift,
      INPUT_BOUNDS.initialGift.min,
      INPUT_BOUNDS.initialGift.max,
      DEFAULT_INPUTS.initialGift
    ),
    annualContribution: clampNumber(
      raw.annualContribution,
      INPUT_BOUNDS.annualContribution.min,
      INPUT_BOUNDS.annualContribution.max,
      DEFAULT_INPUTS.annualContribution
    ),
    annualReturn: clampNumber(
      raw.annualReturn,
      INPUT_BOUNDS.annualReturn.min,
      INPUT_BOUNDS.annualReturn.max,
      DEFAULT_INPUTS.annualReturn
    ),
    inflationRate: clampNumber(
      raw.inflationRate,
      INPUT_BOUNDS.inflationRate.min,
      INPUT_BOUNDS.inflationRate.max,
      DEFAULT_INPUTS.inflationRate
    ),
    spendingRate: clampNumber(
      raw.spendingRate,
      INPUT_BOUNDS.spendingRate.min,
      INPUT_BOUNDS.spendingRate.max,
      DEFAULT_INPUTS.spendingRate
    ),
    adminFee: clampNumber(
      raw.adminFee,
      INPUT_BOUNDS.adminFee.min,
      INPUT_BOUNDS.adminFee.max,
      DEFAULT_INPUTS.adminFee
    ),
    years,
    spendingPolicy: policy,
    smoothingEnabled,
    smoothingWindow,
    hybridWeight: clampNumber(
      raw.hybridWeight,
      INPUT_BOUNDS.hybridWeight.min,
      INPUT_BOUNDS.hybridWeight.max,
      DEFAULT_INPUTS.hybridWeight
    ),
    shockYears,
    shockReturn: clampNumber(
      raw.shockReturn,
      INPUT_BOUNDS.shockReturn.min,
      INPUT_BOUNDS.shockReturn.max,
      DEFAULT_INPUTS.shockReturn
    ),
  };
}

/**
 * Effective quarterly compounding rate from an annual return rate.
 * Supports negative returns (down to -100%, clamped at -50% by sanitizeInputs).
 */
export function toQuarterlyReturn(annualRate) {
  return Math.pow(1 + annualRate, 0.25) - 1;
}

/**
 * Run a full quarterly and annual endowment projection.
 * Returns both Nominal and Real (Today's Dollars) series and reconciled totals.
 */
export function computeProjection(rawInputs = {}) {
  const inputs = sanitizeInputs(rawInputs);
  const {
    initialGift,
    annualContribution,
    annualReturn,
    inflationRate,
    spendingRate,
    adminFee,
    years,
    spendingPolicy,
    smoothingEnabled,
    smoothingWindow,
    hybridWeight,
    shockYears,
    shockReturn,
  } = inputs;

  const quarters = years * 4;
  const sq = spendingRate / 4;
  const fq = adminFee / 4;
  const contributionPerQuarter = annualContribution / 4;
  const effectiveWindow =
    spendingPolicy === SPENDING_POLICIES.MOVING_AVERAGE && smoothingEnabled
      ? smoothingWindow
      : 1;

  // Base for Constant Real Dollar policy: Year 1 target = spendingRate * initialBase
  const constantRealBase = initialGift > 0 ? initialGift : annualContribution;

  const quarterData = [];
  const yearData = Array.from({ length: years }, (_, index) => ({
    year: index + 1,
    appliedAnnualReturn:
      shockYears > 0 && index + 1 <= shockYears ? shockReturn : annualReturn,
    startingBalance: 0,
    contributions: 0,
    distributions: 0,
    adminFees: 0,
    investmentGrowth: 0,
    endingBalance: 0,
    realStartingBalance: 0,
    realContributions: 0,
    realDistributions: 0,
    realAdminFees: 0,
    realInvestmentGrowth: 0,
    realEndingBalance: 0,
    wasCapped: false,
  }));

  let balance = initialGift;
  const priorQuarterEndValues = [];
  let priorYearDistribution = 0;
  let currentYearDistributionAccum = 0;
  let depletedYear = null;

  for (let i = 0; i < quarters; i += 1) {
    const yearIndex = Math.floor(i / 4);
    const quarter = (i % 4) + 1;
    const year = yearIndex + 1;

    const startDeflator = Math.pow(1 + inflationRate, i / 4);
    const endDeflator = Math.pow(1 + inflationRate, (i + 1) / 4);

    if (quarter === 1) {
      yearData[yearIndex].startingBalance = balance;
      yearData[yearIndex].realStartingBalance = balance / startDeflator;
      currentYearDistributionAccum = 0;
    }

    const beginBalance = balance;
    const realBeginBalance = beginBalance / startDeflator;

    // 1) Add quarterly contribution
    const contribution = contributionPerQuarter;
    const balanceAfterContribution = beginBalance + contribution;

    // 2) Apply effective quarterly investment return
    const yearAnnualReturn =
      shockYears > 0 && year <= shockYears ? shockReturn : annualReturn;
    const rq = toQuarterlyReturn(yearAnnualReturn);
    const investmentGrowth = balanceAfterContribution * rq;
    const postGrowthBalance = Math.max(0, balanceAfterContribution + investmentGrowth);

    // 3) Admin fee is ALWAYS charged on current AUM (postGrowthBalance)
    const targetAdminFee = postGrowthBalance * fq;

    // 4) Determine target distribution based on selected spending policy
    let spendingBase = postGrowthBalance;
    let targetDistribution = 0;

    if (spendingPolicy === SPENDING_POLICIES.MOVING_AVERAGE) {
      if (effectiveWindow > 1 && priorQuarterEndValues.length > 0) {
        const windowSize = Math.min(effectiveWindow, priorQuarterEndValues.length);
        const recent = priorQuarterEndValues.slice(-windowSize);
        let sum = 0;
        for (let j = 0; j < recent.length; j += 1) {
          sum += recent[j];
        }
        spendingBase = sum / windowSize;
      } else {
        spendingBase = postGrowthBalance;
      }
      targetDistribution = spendingBase * sq;
    } else if (spendingPolicy === SPENDING_POLICIES.HYBRID) {
      if (year === 1) {
        spendingBase = postGrowthBalance;
        targetDistribution = postGrowthBalance * sq;
      } else {
        const priorAdjustedQuarterly =
          (priorYearDistribution * (1 + inflationRate)) / 4;
        const marketQuarterly = postGrowthBalance * sq;
        targetDistribution =
          hybridWeight * priorAdjustedQuarterly + (1 - hybridWeight) * marketQuarterly;
        spendingBase = sq > 0 ? targetDistribution / sq : postGrowthBalance;
      }
    } else if (spendingPolicy === SPENDING_POLICIES.CONSTANT_REAL) {
      const annualTarget =
        constantRealBase * spendingRate * Math.pow(1 + inflationRate, year - 1);
      targetDistribution = annualTarget / 4;
      spendingBase = constantRealBase * Math.pow(1 + inflationRate, year - 1);
    }

    // 5) Conservation of Money Clamp:
    //    Contractual admin fee is paid first up to available postGrowthBalance;
    //    distribution is capped at remaining balance so no phantom outflow occurs.
    const adminFeeAmount = Math.min(postGrowthBalance, Math.max(0, targetAdminFee));
    const remainingAfterFee = Math.max(0, postGrowthBalance - adminFeeAmount);
    const distribution = Math.min(remainingAfterFee, Math.max(0, targetDistribution));
    const endBalance = Math.max(0, remainingAfterFee - distribution);
    const wasCapped =
      targetAdminFee + targetDistribution > postGrowthBalance + 1e-9;

    if (
      depletedYear === null &&
      endBalance <= 1e-9 &&
      (initialGift > 0 || annualContribution > 0) &&
      (wasCapped || (beginBalance + contribution > 0 && endBalance === 0))
    ) {
      depletedYear = year;
    }

    // Real (Today's Dollars) values — reconciled so real accounting identity holds:
    // realBeginBalance + realContribution + realInvestmentGrowth - realDistribution - realAdminFee === realEndBalance
    const realContribution = contribution / endDeflator;
    const realDistribution = distribution / endDeflator;
    const realAdminFee = adminFeeAmount / endDeflator;
    const realEndBalance = endBalance / endDeflator;
    const realInvestmentGrowth =
      realEndBalance - realBeginBalance - realContribution + realDistribution + realAdminFee;

    balance = endBalance;
    priorQuarterEndValues.push(endBalance);
    currentYearDistributionAccum += distribution;

    quarterData.push({
      quarterIndex: i + 1,
      year,
      quarter,
      appliedAnnualReturn: yearAnnualReturn,
      beginBalance,
      contribution,
      investmentGrowth,
      postGrowthBalance,
      spendingBase,
      targetDistribution,
      targetAdminFee,
      distribution,
      adminFee: adminFeeAmount,
      endBalance,
      wasCapped,
      deflator: endDeflator,
      realBeginBalance,
      realContribution,
      realInvestmentGrowth,
      realDistribution,
      realAdminFee,
      realEndBalance,
    });

    const currentYear = yearData[yearIndex];
    currentYear.contributions += contribution;
    currentYear.distributions += distribution;
    currentYear.adminFees += adminFeeAmount;
    currentYear.investmentGrowth += investmentGrowth;
    currentYear.realContributions += realContribution;
    currentYear.realDistributions += realDistribution;
    currentYear.realAdminFees += realAdminFee;
    currentYear.realInvestmentGrowth += realInvestmentGrowth;
    if (wasCapped) {
      currentYear.wasCapped = true;
    }

    if (quarter === 4) {
      currentYear.endingBalance = endBalance;
      currentYear.realEndingBalance = realEndBalance;
      priorYearDistribution = currentYearDistributionAccum;
    }
  }

  let subsequentContributions = 0;
  let totalDistributions = 0;
  let totalAdminFees = 0;
  let investmentGrowth = 0;
  let realSubsequentContributions = 0;
  let realTotalDistributions = 0;
  let realTotalAdminFees = 0;
  let realInvestmentGrowth = 0;

  for (let i = 0; i < quarterData.length; i += 1) {
    const q = quarterData[i];
    subsequentContributions += q.contribution;
    totalDistributions += q.distribution;
    totalAdminFees += q.adminFee;
    investmentGrowth += q.investmentGrowth;
    realSubsequentContributions += q.realContribution;
    realTotalDistributions += q.realDistribution;
    realTotalAdminFees += q.realAdminFee;
    realInvestmentGrowth += q.realInvestmentGrowth;
  }

  const finalDeflator = Math.pow(1 + inflationRate, years);
  const realFinalValue = balance / finalDeflator;
  const realRetentionRatio = initialGift > 0 ? realFinalValue / initialGift : null;

  return {
    inputs,
    quarterData,
    yearData,
    totals: {
      initialGift,
      subsequentContributions,
      totalCapitalContributed: initialGift + subsequentContributions,
      totalDistributions,
      totalAdminFees,
      investmentGrowth,
      finalValue: balance,
      realSubsequentContributions,
      realTotalCapitalContributed: initialGift + realSubsequentContributions,
      realTotalDistributions,
      realTotalAdminFees,
      realInvestmentGrowth,
      realFinalValue,
      realRetentionRatio,
      depletedYear,
      firstYearDistribution: yearData[0]?.distributions ?? 0,
      finalYearDistribution: yearData[yearData.length - 1]?.distributions ?? 0,
      realFirstYearDistribution: yearData[0]?.realDistributions ?? 0,
      realFinalYearDistribution: yearData[yearData.length - 1]?.realDistributions ?? 0,
    },
  };
}

/**
 * Compare projections with and without administrative fees to measure BOTH
 * ending balance lost to fees AND cumulative charitable distributions lost to fees.
 */
export function computeFeeImpact(rawInputs = {}) {
  const sanitized = sanitizeInputs(rawInputs);
  const withFees = computeProjection(sanitized);
  const withoutFees = computeProjection({
    ...sanitized,
    adminFee: 0,
  });

  const endingBalanceLost =
    withoutFees.totals.finalValue - withFees.totals.finalValue;
  const distributionsLost =
    withoutFees.totals.totalDistributions - withFees.totals.totalDistributions;
  const totalEconomicCost = endingBalanceLost + distributionsLost;
  const feesPaid = withFees.totals.totalAdminFees;

  const realEndingBalanceLost =
    withoutFees.totals.realFinalValue - withFees.totals.realFinalValue;
  const realDistributionsLost =
    withoutFees.totals.realTotalDistributions - withFees.totals.realTotalDistributions;
  const realTotalEconomicCost = realEndingBalanceLost + realDistributionsLost;
  const realFeesPaid = withFees.totals.realTotalAdminFees;

  return {
    withFees,
    withoutFees,
    impact: {
      finalWithFees: withFees.totals.finalValue,
      finalWithoutFees: withoutFees.totals.finalValue,
      endingBalanceLost,
      distributionsLost,
      totalEconomicCost,
      feesPaid,
      costMultiplier: feesPaid > 0 ? totalEconomicCost / feesPaid : 0,
      realFinalWithFees: withFees.totals.realFinalValue,
      realFinalWithoutFees: withoutFees.totals.realFinalValue,
      realEndingBalanceLost,
      realDistributionsLost,
      realTotalEconomicCost,
      realFeesPaid,
      realCostMultiplier: realFeesPaid > 0 ? realTotalEconomicCost / realFeesPaid : 0,
    },
  };
}

/**
 * Serialize projection yearData into an RFC-4180 CSV string containing both
 * Nominal and Real (Today's Dollars) figures plus policy metadata.
 */
export function buildCsvContent(projection) {
  const { inputs, yearData } = projection;
  const headers = [
    "Year",
    "Spending Policy",
    "Annual Return (%)",
    "Inflation Rate (%)",
    "Nominal Starting Balance",
    "Nominal Annual Contributions",
    "Nominal Distributions",
    "Nominal Admin Fees",
    "Nominal Investment Growth",
    "Nominal Ending Balance",
    "Real Starting Balance",
    "Real Annual Contributions",
    "Real Distributions",
    "Real Admin Fees",
    "Real Investment Growth",
    "Real Ending Balance",
  ];

  const escapeCsv = (val) => {
    const str = String(val);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const rows = yearData.map((y) => [
    y.year,
    inputs.spendingPolicy,
    (y.appliedAnnualReturn * 100).toFixed(2),
    (inputs.inflationRate * 100).toFixed(2),
    Math.round(y.startingBalance),
    Math.round(y.contributions),
    Math.round(y.distributions),
    Math.round(y.adminFees),
    Math.round(y.investmentGrowth),
    Math.round(y.endingBalance),
    Math.round(y.realStartingBalance),
    Math.round(y.realContributions),
    Math.round(y.realDistributions),
    Math.round(y.realAdminFees),
    Math.round(y.realInvestmentGrowth),
    Math.round(y.realEndingBalance),
  ]);

  return [headers, ...rows].map((row) => row.map(escapeCsv).join(",")).join("\n");
}
