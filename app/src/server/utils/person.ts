/**
 * A person's name and initials, worked out from their email address, which is
 * all `cms_identities` holds: "priya.shah@example.com" is Priya Shah, PS.
 */
export interface Person {
  name: string;
  initials: string;
  /** Which of the avatar colours is theirs, 1 to `PERSON_TONES`. */
  tone: number;
}

/** How many `--person-n` colours `base.css` declares. */
export const PERSON_TONES = 6;

const capitalised = (word: string): string =>
  word.charAt(0).toUpperCase() + word.slice(1);

export const personFromEmail = (email: string): Person => {
  const local = email.split("@")[0].split("+")[0];
  const words = local.split(/[._-]+/).filter((word) => word !== "");
  if (words.length === 0) words.push(email);
  const ends = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  let sum = 0;
  for (const char of email.toLowerCase()) {
    sum = (sum * 31 + (char.codePointAt(0) ?? 0)) % 997;
  }
  return {
    name: words.map(capitalised).join(" "),
    initials: ends.map((word) => word.charAt(0).toUpperCase()).join(""),
    tone: (sum % PERSON_TONES) + 1,
  };
};
