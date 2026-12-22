import { describe, expect, it } from "vitest";

import { renameWhenFree } from "../../src/core/jobStore.js";

const failure = (code: string): Error => Object.assign(new Error(code), { code });

describe("renaming over a locked file", () => {
  it("tries again while the file is locked", async () => {
    let calls = 0;
    await renameWhenFree("a", "b", () => {
      calls += 1;
      return calls < 3 ? Promise.reject(failure("EPERM")) : Promise.resolve();
    });
    expect(calls).toBe(3);
  });

  it("gives up on a lasting lock, and at once on any other error", async () => {
    let calls = 0;
    const always = (code: string) => (): Promise<void> => { calls += 1; return Promise.reject(failure(code)); };
    await expect(renameWhenFree("a", "b", always("ENOENT"))).rejects.toThrow("ENOENT");
    expect(calls).toBe(1);
    await expect(renameWhenFree("a", "b", always("EBUSY"))).rejects.toThrow("EBUSY");
    expect(calls).toBe(11);
  });
});
