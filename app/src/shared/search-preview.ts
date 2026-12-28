// What the page editor says about a page's search description. The server
// renders it, and the client writes it again as the editor types, so it lives
// here for both.

/** Longer than this, Google and Bing usually cut a description short. */
const DESCRIPTION_FITS = 160;

export const descriptionNote = (description: string): string => {
  const { length } = Array.from(description.trim());
  if (length === 0) return "Shown in search results and when shared.";
  const count = `${length} ${length === 1 ? "character" : "characters"}.`;
  return length > DESCRIPTION_FITS
    ? `${count} Search engines may cut this short.`
    : `${count} Fits in most search results.`;
};

/** The words under the title in the search preview. */
export const descriptionPreview = (description: string): string =>
  description.trim() || "No description yet. The site uses its default.";
