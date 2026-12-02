import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_INPUTS,
  INPUT_BOUNDS,
  SCENARIO_PRESETS,
  SPENDING_POLICIES,
  buildCsvContent,
  computeFeeImpact,
  computeProjection,
  sanitizeInputs,
  toQuarterlyReturn,
} from "../engine.mjs";

const EPSILON = 1e-6;

function assertApprox(actual, expected, tol = EPSILON, msg = "") {
  const diff = Math.abs(actual - expected);
  assert.ok(
    diff <= tol,
    `${msg ? `${msg}: ` : ""}expected ${expected}, got ${actual} (diff ${diff} > ${tol})`
  );
}

function assertConservationOfMoney(projection, label) {
  const { inputs, quarterData, yearData, totals } = projection;

  assert.equal(quarterData.length, inputs.years * 4, `${label}: quarter count`);
  assert.equal(yearData.length, inputs.years, `${label}: year count`);

  // Every single quarter: exact nominal and real conservation
  for (const q of quarterData) {
    assert.ok(q.endBalance >= 0, `${label} Q${q.quarterIndex}: negative balance`);
    assert.ok(q.distribution >= 0, `${label} Q${q.quarterIndex}: negative distribution`);
    assert.ok(q.adminFee >= 0, `${label} Q${q.quarterIndex}: negative admin fee`);
    assert.ok(
      q.distribution + q.adminFee <= q.postGrowthBalance + 1e-7,
      `${label} Q${q.quarterIndex}: outflows exceed postGrowthBalance`
    );

    const scale = Math.max(1, Math.abs(q.beginBalance), Math.abs(q.postGrowthBalance));
    const tol = 1e-7 * scale;

    const nominalReconciled =
      q.beginBalance + q.contribution + q.investmentGrowth - q.distribution - q.adminFee;
    assertApprox(
      nominalReconciled,
      q.endBalance,
      tol,
      `${label} Q${q.quarterIndex} nominal identity`
    );

    const realReconciled =
      q.realBeginBalance +
      q.realContribution +
      q.realInvestmentGrowth -
      q.realDistribution -
      q.realAdminFee;
    assertApprox(
      realReconciled,
      q.realEndBalance,
      tol,
      `${label} Q${q.quarterIndex} real identity`
    );
  }

  // Every single year: exact nominal and real conservation
  for (const y of yearData) {
    const scale = Math.max(1, Math.abs(y.startingBalance), Math.abs(y.endingBalance));
    const tol = 1e-6 * scale;

    const nominalYearReconciled =
      y.startingBalance +
      y.contributions +
      y.investmentGrowth -
      y.distributions -
      y.adminFees;
    assertApprox(
      nominalYearReconciled,
      y.endingBalance,
      tol,
      `${label} Year ${y.year} nominal identity`
    );

    const realYearReconciled =
      y.realStartingBalance +
      y.realContributions +
      y.realInvestmentGrowth -
      y.realDistributions -
      y.realAdminFees;
    assertApprox(
      realYearReconciled,
      y.realEndingBalance,
      tol,
      `${label} Year ${y.year} real identity`
    );
  }

  // Full-horizon nominal and real conservation
  const totalScale = Math.max(
    1,
    totals.initialGift,
    totals.finalValue,
    totals.totalDistributions
  );
  const totalTol = 1e-5 * totalScale;

  const nominalTotal =
    totals.initialGift +
    totals.subsequentContributions +
    totals.investmentGrowth -
    totals.totalDistributions -
    totals.totalAdminFees;
  assertApprox(nominalTotal, totals.finalValue, totalTol, `${label} full nominal identity`);

  const realTotal =
    totals.initialGift +
    totals.realSubsequentContributions +
    totals.realInvestmentGrowth -
    totals.realTotalDistributions -
    totals.realTotalAdminFees;
  assertApprox(realTotal, totals.realFinalValue, totalTol, `${label} full real identity`);
}

describe("Conservation of money across scenarios", () => {
  it("preserves exact accounting identity on default baseline (100 years)", () => {
    const proj = computeProjection(DEFAULT_INPUTS);
    assertConservationOfMoney(proj, "default baseline");
  });

  it("prevents phantom outflows on previously broken extreme depletion case ($100k / 0% / 80% spend / 10% fee / 12Q smoothing)", () => {
    const proj = computeProjection({
      initialGift: 100_000,
      annualContribution: 0,
      annualReturn: 0,
      inflationRate: 0.025,
      spendingRate: 0.8,
      adminFee: 0.1,
      years: 10,
      spendingPolicy: SPENDING_POLICIES.MOVING_AVERAGE,
      smoothingEnabled: true,
      smoothingWindow: 12,
    });

    assertConservationOfMoney(proj, "extreme 12Q depletion");

    // With 0% return and $0 contributions, total outflows + ending balance MUST equal $100,000 exactly!
    const totalOutflows = proj.totals.totalDistributions + proj.totals.totalAdminFees;
    assertApprox(
      totalOutflows + proj.totals.finalValue,
      100_000,
      1e-6,
      "Total paid out + ending balance must not exceed initial $100,000"
    );
    assert.ok(proj.totals.finalValue <= 1e-6, "Endowment should fully deplete");
    assert.ok(proj.totals.depletedYear !== null, "depletedYear should be recorded");
    assert.ok(
      proj.quarterData.some((q) => q.wasCapped),
      "At least one quarter should have triggered the conservation clamp"
    );
  });

  it("handles severe negative returns (-25% and -50%) without NaN or negative balances", () => {
    for (const annualReturn of [-0.25, -0.5]) {
      const proj = computeProjection({
        initialGift: 1_000_000,
        annualContribution: 25_000,
        annualReturn,
        inflationRate: 0.03,
        spendingRate: 0.05,
        adminFee: 0.01,
        years: 20,
        spendingPolicy: SPENDING_POLICIES.MOVING_AVERAGE,
        smoothingEnabled: true,
        smoothingWindow: 12,
      });
      assertConservationOfMoney(proj, `negative return ${annualReturn}`);
    }
  });

  it("preserves conservation across all presets and spending policies", () => {
    for (const preset of Object.values(SCENARIO_PRESETS)) {
      const proj = computeProjection(preset.inputs);
      assertConservationOfMoney(proj, `preset:${preset.id}`);
    }
  });

  it("works cleanly when initialGift is 0 and annualContribution > 0", () => {
    const proj = computeProjection({
      initialGift: 0,
      annualContribution: 500_000,
      annualReturn: 0.07,
      inflationRate: 0.025,
      spendingRate: 0.04,
      adminFee: 0.005,
      years: 25,
      spendingPolicy: SPENDING_POLICIES.CONSTANT_REAL,
    });
    assertConservationOfMoney(proj, "zero initial gift");
    assert.equal(proj.totals.initialGift, 0);
    assertApprox(proj.totals.subsequentContributions, 500_000 * 25, 1e-4);
    assert.equal(proj.totals.realRetentionRatio, null);
  });
});

describe("Institutional rate & fee calculations", () => {
  it("charges admin fees on current AUM rather than lagged smoothing base", () => {
    const proj = computeProjection({
      initialGift: 1_000_000,
      annualContribution: 0,
      annualReturn: 0.2, // high return creates wide divergence between current AUM and 12Q lagged avg
      inflationRate: 0.02,
      spendingRate: 0.04,
      adminFee: 0.01,
      years: 5,
      spendingPolicy: SPENDING_POLICIES.MOVING_AVERAGE,
      smoothingEnabled: true,
      smoothingWindow: 12,
    });

    const fq = 0.01 / 4;
    let sawDivergence = false;

    for (const q of proj.quarterData) {
      // Admin fee must ALWAYS equal current post-growth AUM * (adminFee / 4)
      assertApprox(
        q.adminFee,
        q.postGrowthBalance * fq,
        1e-6,
        `Q${q.quarterIndex} admin fee on current AUM`
      );
      if (Math.abs(q.postGrowthBalance - q.spendingBase) > 1000) {
        sawDivergence = true;
        // Explicitly prove admin fee is NOT computed from lagged spendingBase
        assert.notEqual(
          Math.round(q.adminFee),
          Math.round(q.spendingBase * fq),
          `Q${q.quarterIndex} admin fee must not use lagged spendingBase`
        );
      }
    }

    assert.ok(sawDivergence, "Expected current AUM to diverge from 12Q lagged base");
  });

  it("compounds effective quarterly returns accurately for positive and negative returns", () => {
    for (const r of [-0.5, -0.25, 0, 0.084, 0.25]) {
      const rq = toQuarterlyReturn(r);
      assertApprox(Math.pow(1 + rq, 4) - 1, r, 1e-12);
    }

    // With 0 spending and 0 fees, 1 year at -25% turns $1,000,000 into exactly $750,000
    const bear = computeProjection({
      initialGift: 1_000_000,
      annualContribution: 0,
      annualReturn: -0.25,
      inflationRate: 0,
      spendingRate: 0,
      adminFee: 0,
      years: 1,
    });
    assertApprox(bear.totals.finalValue, 750_000, 1e-6);
  });

  it("uses rate / 4 for quarterly spending and admin fees", () => {
    const proj = computeProjection({
      initialGift: 1_000_000,
      annualContribution: 0,
      annualReturn: 0,
      inflationRate: 0,
      spendingRate: 0.04,
      adminFee: 0.01,
      years: 1,
      spendingPolicy: SPENDING_POLICIES.MOVING_AVERAGE,
      smoothingEnabled: false,
    });

    const q1 = proj.quarterData[0];
    assertApprox(q1.distribution, 1_000_000 * (0.04 / 4), 1e-6);
    assertApprox(q1.adminFee, 1_000_000 * (0.01 / 4), 1e-6);
  });

  it("applies contractual admin fee priority when balance cannot cover both fee and distribution", () => {
    const proj = computeProjection({
      initialGift: 100_000,
      annualContribution: 0,
      annualReturn: 0,
      inflationRate: 0,
      spendingRate: 1.0, // 25% per quarter -> $25k target
      adminFee: 0.25, // 6.25% per quarter
      years: 1,
      spendingPolicy: SPENDING_POLICIES.CONSTANT_REAL,
    });
    // Increase target distribution above balance by triggering 100% spending rate with high inflation
    const extreme = computeProjection({
      initialGift: 100_000,
      annualContribution: 0,
      annualReturn: -0.5,
      inflationRate: 0.25,
      spendingRate: 1.0,
      adminFee: 0.2,
      years: 5,
      spendingPolicy: SPENDING_POLICIES.CONSTANT_REAL,
    });
    const cappedQ = extreme.quarterData.find((q) => q.wasCapped);
    assert.ok(cappedQ, "Expected a capped quarter");
    assertApprox(
      cappedQ.adminFee,
      Math.min(cappedQ.postGrowthBalance, cappedQ.targetAdminFee),
      1e-6
    );
    assertApprox(cappedQ.distribution, cappedQ.postGrowthBalance - cappedQ.adminFee, 1e-6);
    assertApprox(cappedQ.endBalance, 0, 1e-6);
    assertConservationOfMoney(proj, "priority check");
    assertConservationOfMoney(extreme, "extreme priority check");
  });
});

describe("Spending policies & inflation modeling", () => {
  it("implements Hybrid (Yale / Stanford) 70/30 rule accurately", () => {
    const proj = computeProjection({
      initialGift: 10_000_000,
      annualContribution: 0,
      annualReturn: 0.08,
      inflationRate: 0.03,
      spendingRate: 0.05,
      adminFee: 0,
      years: 3,
      spendingPolicy: SPENDING_POLICIES.HYBRID,
      hybridWeight: 0.7,
    });

    const year1Dist = proj.yearData[0].distributions;
    const y2q1 = proj.quarterData[4]; // Year 2, Q1
    const expectedTarget =
      0.7 * ((year1Dist * 1.03) / 4) + 0.3 * (y2q1.postGrowthBalance * (0.05 / 4));

    assertApprox(y2q1.targetDistribution, expectedTarget, 1e-4, "Year 2 Q1 Yale/Stanford target");
    assertApprox(y2q1.distribution, expectedTarget, 1e-4);
  });

  it("implements Constant Real Dollar policy preserving purchasing power of grants", () => {
    const proj = computeProjection({
      initialGift: 10_000_000,
      annualContribution: 0,
      annualReturn: 0.09,
      inflationRate: 0.04,
      spendingRate: 0.04,
      adminFee: 0,
      years: 10,
      spendingPolicy: SPENDING_POLICIES.CONSTANT_REAL,
    });

    // Nominal annual distribution grows by 4% every year starting from $400,000
    for (let i = 0; i < proj.yearData.length; i += 1) {
      const y = proj.yearData[i];
      const expectedNominal = 400_000 * Math.pow(1.04, i);
      assertApprox(y.distributions, expectedNominal, 1e-3, `Year ${y.year} constant real nominal`);
    }
  });

  it("deflates Real (Today's Dollars) accurately when return equals inflation", () => {
    const proj = computeProjection({
      initialGift: 1_000_000,
      annualContribution: 0,
      annualReturn: 0.05,
      inflationRate: 0.05,
      spendingRate: 0,
      adminFee: 0,
      years: 20,
    });

    // Nominal grows at 5%/yr, Real stays flat at $1,000,000 with ~0 real growth!
    assertApprox(proj.totals.finalValue, 1_000_000 * Math.pow(1.05, 20), 1e-2);
    assertApprox(proj.totals.realFinalValue, 1_000_000, 1e-4);
    assertApprox(proj.totals.realInvestmentGrowth, 0, 1e-4);
    assertApprox(proj.totals.realRetentionRatio, 1.0, 1e-6);
  });

  it("applies early market shock returns only during shockYears", () => {
    const proj = computeProjection({
      initialGift: 10_000_000,
      annualContribution: 0,
      annualReturn: 0.08,
      inflationRate: 0.02,
      spendingRate: 0,
      adminFee: 0,
      years: 4,
      shockYears: 2,
      shockReturn: -0.25,
    });

    assert.equal(proj.yearData[0].appliedAnnualReturn, -0.25);
    assert.equal(proj.yearData[1].appliedAnnualReturn, -0.25);
    assert.equal(proj.yearData[2].appliedAnnualReturn, 0.08);
    assert.equal(proj.yearData[3].appliedAnnualReturn, 0.08);

    const expectedFinal = 10_000_000 * 0.75 * 0.75 * 1.08 * 1.08;
    assertApprox(proj.totals.finalValue, expectedFinal, 1e-2);
  });
});

describe("Fee impact analysis", () => {
  it("reports ending balance lost, cumulative distributions lost, and total economic cost", () => {
    const { withFees, withoutFees, impact } = computeFeeImpact(DEFAULT_INPUTS);

    assert.ok(impact.feesPaid > 0, "Direct fees paid should be positive");
    assert.ok(impact.endingBalanceLost > 0, "Ending balance lost to fees should be positive");
    assert.ok(
      impact.distributionsLost > 0,
      "Cumulative charitable distributions lost to fees should be positive"
    );
    assertApprox(
      impact.totalEconomicCost,
      impact.endingBalanceLost + impact.distributionsLost,
      1e-4,
      "Total economic cost = ending value lost + lost distributions"
    );
    assertApprox(
      impact.realTotalEconomicCost,
      impact.realEndingBalanceLost + impact.realDistributionsLost,
      1e-4,
      "Real total economic cost = real ending value lost + real lost distributions"
    );
    assert.ok(
      impact.distributionsLost > 100_000_000,
      "Over 100 years on $10M at 0.44% fee, lost grantmaking exceeds $100M"
    );
    assert.equal(impact.finalWithFees, withFees.totals.finalValue);
    assert.equal(impact.finalWithoutFees, withoutFees.totals.finalValue);
  });

  it("reports zero fee impact when adminFee is 0", () => {
    const { impact } = computeFeeImpact({ ...DEFAULT_INPUTS, adminFee: 0 });
    assert.equal(impact.feesPaid, 0);
    assert.equal(impact.endingBalanceLost, 0);
    assert.equal(impact.distributionsLost, 0);
    assert.equal(impact.totalEconomicCost, 0);
    assert.equal(impact.costMultiplier, 0);
  });
});

describe("Input sanitization & bounds", () => {
  it("clamps runaway horizons, out-of-range rates, and invalid/NaN values safely", () => {
    const clamped = sanitizeInputs({
      initialGift: -500,
      annualContribution: Number.NaN,
      annualReturn: 5.0,
      inflationRate: -0.99,
      spendingRate: 2.5,
      adminFee: 0.99,
      years: 999999,
      spendingPolicy: "invalid-policy",
      smoothingWindow: 100,
      hybridWeight: 5,
      shockYears: 50,
      shockReturn: -0.95,
    });

    assert.equal(clamped.initialGift, INPUT_BOUNDS.initialGift.min);
    assert.equal(clamped.annualContribution, DEFAULT_INPUTS.annualContribution);
    assert.equal(clamped.annualReturn, INPUT_BOUNDS.annualReturn.max);
    assert.equal(clamped.inflationRate, INPUT_BOUNDS.inflationRate.min);
    assert.equal(clamped.spendingRate, INPUT_BOUNDS.spendingRate.max);
    assert.equal(clamped.adminFee, INPUT_BOUNDS.adminFee.max);
    assert.equal(clamped.years, INPUT_BOUNDS.years.max);
    assert.equal(clamped.spendingPolicy, DEFAULT_INPUTS.spendingPolicy);
    assert.equal(clamped.smoothingWindow, INPUT_BOUNDS.smoothingWindow.max);
    assert.equal(clamped.hybridWeight, INPUT_BOUNDS.hybridWeight.max);
    assert.equal(clamped.shockYears, INPUT_BOUNDS.shockYears.max);
    assert.equal(clamped.shockReturn, INPUT_BOUNDS.shockReturn.min);
  });

  it("clamps years <= 0 to 1 and smoothingWindow <= 0 to 1", () => {
    const clamped = sanitizeInputs({ years: 0, smoothingWindow: -5, shockYears: 3 });
    assert.equal(clamped.years, 1);
    assert.equal(clamped.smoothingWindow, 1);
    assert.equal(clamped.shockYears, 1); // shockYears cannot exceed years
  });
});

describe("CSV export builder", () => {
  it("exports both nominal and real columns with metadata for every year", () => {
    const proj = computeProjection({ ...DEFAULT_INPUTS, years: 5 });
    const csv = buildCsvContent(proj);
    const lines = csv.split("\n");
    assert.equal(lines.length, 6, "Header + 5 year rows");
    assert.match(lines[0], /Nominal Ending Balance/);
    assert.match(lines[0], /Real Ending Balance/);
    assert.match(lines[0], /Spending Policy/);
    assert.equal(lines[1].split(",").length, 16);
  });
});
