import { describe, expect, it } from "vitest";
import { costBetween, summarizeCost, type MeteredResource } from "./cost";

const H = 3_600_000;
const NOW = Date.UTC(2026, 10, 28, 12, 0, 0); // 28 Nov 2026 12:00 UTC
const NOV_1 = Date.UTC(2026, 10, 1);
const DEC_1 = Date.UTC(2026, 11, 1);

describe("costBetween", () => {
  it("charges only the overlap with the window", () => {
    const r: MeteredResource = { service: "EC2 - Compute", hourlyRate: 1, startedAt: NOV_1 - 10 * H, stoppedAt: NOV_1 + 5 * H };
    expect(costBetween(r, NOV_1, NOW)).toBeCloseTo(5);
  });

  it("is zero when the resource ran outside the window", () => {
    const r: MeteredResource = { service: "S3", hourlyRate: 1, startedAt: 0, stoppedAt: NOV_1 - H };
    expect(costBetween(r, NOV_1, NOW)).toBe(0);
  });
});

describe("summarizeCost", () => {
  it("is all zero for a new account", () => {
    const s = summarizeCost([], [], NOW);
    expect(s.monthToDate).toBe(0);
    expect(s.forecast).toBe(0);
    expect(s.hasUsage).toBe(false);
    expect(s.history).toHaveLength(6);
    expect(s.history.at(-1)!.month).toBe("2026-11");
    expect(s.history[0].month).toBe("2026-06");
  });

  it("computes month-to-date and forecast for a running t3.micro started 3 days ago", () => {
    const rate = 0.0132;
    const r: MeteredResource = { service: "EC2 - Compute", hourlyRate: rate, startedAt: NOW - 72 * H, stoppedAt: null };
    const s = summarizeCost([r], [], NOW);
    const hoursLeft = (DEC_1 - NOW) / H; // 60
    expect(s.monthToDate).toBeCloseTo(72 * rate, 2); // $0.95
    expect(s.forecast).toBeCloseTo((72 + hoursLeft) * rate, 2); // $1.74
    expect(s.runningHourly).toBeCloseTo(rate, 4);
  });

  it("stopped resources add to month-to-date but not to the forecast burn", () => {
    const r: MeteredResource = { service: "Relational Database Service", hourlyRate: 0.026, startedAt: NOV_1, stoppedAt: NOV_1 + 100 * H };
    const s = summarizeCost([r], [], NOW);
    expect(s.monthToDate).toBeCloseTo(2.6, 2);
    expect(s.forecast).toBeCloseTo(2.6, 2);
  });

  it("splits a resource across month boundaries in the history", () => {
    const OCT_31 = Date.UTC(2026, 9, 31);
    const r: MeteredResource = { service: "Virtual Private Cloud", hourlyRate: 1, startedAt: OCT_31, stoppedAt: NOV_1 + 24 * H };
    const s = summarizeCost([r], [], NOW);
    const oct = s.history.find((b) => b.month === "2026-10")!;
    const nov = s.history.find((b) => b.month === "2026-11")!;
    expect(oct["Virtual Private Cloud"]).toBe(24);
    expect(nov["Virtual Private Cloud"]).toBe(24);
    expect(s.lastMonth).toBe(24);
  });

  it("adds imported usage records to their month", () => {
    const s = summarizeCost([], [{ service: "S3", month: "2026-09", amount: 1.5 }], NOW);
    expect(s.history.find((b) => b.month === "2026-09")!.S3).toBe(1.5);
    expect(s.monthToDate).toBe(0);
  });
});
