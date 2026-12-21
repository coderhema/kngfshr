import { describe, expect, it } from "vitest";

import { matchOptions } from "./option-match.js";

describe("matchOptions", () => {
  it("ignores quotes a student puts around an option", () => {
    expect(matchOptions('"Nigeria"', ["Nigeria", "Ghana"])).toEqual(["Nigeria"]);
    expect(matchOptions("“Yes”", ["Yes", "No"])).toEqual(["Yes"]);
  });

  it("maps a leading word onto a unique one-word option", () => {
    expect(matchOptions("Yes I am", ["Yes", "No"])).toEqual(["Yes"]);
    expect(matchOptions("No, I finish in June", ["Yes", "No"])).toEqual(["No"]);
  });
});
