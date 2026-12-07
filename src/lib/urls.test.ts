import { describe, expect, it } from "vitest";
import { isOpenableUrl } from "./urls";

describe("isOpenableUrl", () => {
  it.each([
    ["https://www.linkedin.com/in/example", true],
    ["http://example.invalid/x", true],
    ["javascript:alert(1)", false],
    ["data:text/html,hi", false],
    ["linkedin.com/in/example", false],
    ["", false],
    [null, false],
  ])("%s → %s", (url, expected) => expect(isOpenableUrl(url)).toBe(expected));
});
