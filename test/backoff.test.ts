import { describe, expect, it } from "vitest";
import { backoffMs } from "../src/backoff.js";

const opts = { baseMs: 1_000, capMs: 30_000 };

describe("backoffMs", () => {
  it("doubles per attempt and stays between half and the full delay", () => {
    expect(backoffMs(1, opts, () => 0)).toBe(500);
    expect(backoffMs(1, opts, () => 1)).toBe(1_000);
    expect(backoffMs(3, opts, () => 0)).toBe(2_000);
    expect(backoffMs(3, opts, () => 1)).toBe(4_000);
  });

  it("never goes over the cap", () => {
    expect(backoffMs(20, opts, () => 1)).toBe(30_000);
    expect(backoffMs(20, opts, () => 0)).toBe(15_000);
  });
});
