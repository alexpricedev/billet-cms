/**
 * Captions: one WebVTT file and the language it is in.
 *
 * The file is read, never trusted by its name: it must be UTF-8 text that opens
 * with `WEBVTT` and holds at least one timed line. A `.srt` renamed `.vtt` is the
 * usual mistake, and a player given one shows nothing and says nothing.
 */
import { MAX_CAPTIONS_UPLOAD_BYTES } from "@alexpricedev/billet-cms/contract";

/**
 * The languages the captions form offers, as a `srclang` tag and the name a
 * player's menu shows. English is first because it is the default.
 */
export const CAPTION_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "ar", label: "Arabic" },
  { code: "bn", label: "Bengali" },
  { code: "zh", label: "Chinese" },
  { code: "nl", label: "Dutch" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "gu", label: "Gujarati" },
  { code: "hi", label: "Hindi" },
  { code: "ga", label: "Irish" },
  { code: "it", label: "Italian" },
  { code: "ja", label: "Japanese" },
  { code: "pl", label: "Polish" },
  { code: "pt", label: "Portuguese" },
  { code: "pa", label: "Punjabi" },
  { code: "ro", label: "Romanian" },
  { code: "gd", label: "Scottish Gaelic" },
  { code: "es", label: "Spanish" },
  { code: "ta", label: "Tamil" },
  { code: "tr", label: "Turkish" },
  { code: "uk", label: "Ukrainian" },
  { code: "ur", label: "Urdu" },
  { code: "cy", label: "Welsh" },
] as const;

export const DEFAULT_CAPTION_LANGUAGE = "en";

/** The language with this code, or `null` for one the form doesn't offer. */
export const captionLanguage = (
  code: string,
): { code: string; label: string } | null =>
  CAPTION_LANGUAGES.find((language) => language.code === code) ?? null;

const NOT_CAPTIONS =
  "That isn't a WebVTT captions file. Save the captions as .vtt and try again.";

/** Why these bytes can't be a video's captions, or `null` when they can. */
export const checkCaptions = (bytes: Uint8Array): string | null => {
  if (bytes.length === 0) return "Choose a captions file to upload.";
  if (bytes.length > MAX_CAPTIONS_UPLOAD_BYTES) {
    return `That captions file is larger than ${MAX_CAPTIONS_UPLOAD_BYTES / (1024 * 1024)} MB.`;
  }
  let text: string;
  try {
    // Decoding also drops a byte order mark, which the format allows.
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return NOT_CAPTIONS;
  }
  if (!/^WEBVTT(?:[ \t\r\n]|$)/.test(text)) return NOT_CAPTIONS;
  if (!text.includes("-->")) return "That captions file has no captions in it.";
  return null;
};
