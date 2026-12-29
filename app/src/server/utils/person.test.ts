import { describe, expect, test } from "bun:test";
import { PERSON_TONES, personFromEmail } from "./person";

describe("personFromEmail", () => {
  test.each([
    ["priya.shah@example.com", "Priya Shah", "PS"],
    ["leo@example.com", "Leo", "L"],
    ["mei_lin+cms@example.com", "Mei Lin", "ML"],
    [
      "zofia.wisniewska-kowalczyk@example.com",
      "Zofia Wisniewska Kowalczyk",
      "ZK",
    ],
    ["._@example.com", "._@example.com", "."],
  ])("%s is %s", (email, name, initials) => {
    expect(personFromEmail(email)).toMatchObject({ name, initials });
  });

  test("a person keeps one colour, and base.css has it", async () => {
    const css = await Bun.file(
      new URL("../../client/base.css", import.meta.url),
    ).text();
    const { tone } = personFromEmail("leo@example.com");
    expect(personFromEmail("Leo@Example.com").tone).toBe(tone);
    for (let n = 1; n <= PERSON_TONES; n++) {
      expect(css).toContain(`--person-${n}:`);
    }
  });
});
