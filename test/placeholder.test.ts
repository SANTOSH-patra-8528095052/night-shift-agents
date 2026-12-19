import { describe, expect, it } from "vitest";

import { identity } from "../src/placeholder.js";

describe("identity", () => {
  it("returns the same value", () => {
    const n = 123;
    expect(identity(n)).toBe(123);

    const obj = { a: 1 };
    expect(identity(obj)).toBe(obj);
  });
});
