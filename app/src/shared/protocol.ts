// The header and field names the client's fetch helper and the server agree
// on. One definition, imported by both, so a rename can't half-land. Like
// everything in src/shared/, no DOM and no Node imports.

// Sent by `server.submit` so a controller can answer with a rendered fragment
// (a row, a card) instead of the redirect a plain form post gets.
export const FRAGMENT_HEADER = "X-Fragment";

// The CSRF token travels as a header on enhanced requests and as a hidden
// field on plain form posts; `checkCsrf` reads the header first. On a 403 for
// a stale-but-authentic token, a fragment response carries a fresh token in
// the same header so the client can retry once.
export const CSRF_HEADER = "X-CSRF-Token";
export const CSRF_FIELD = "_csrf";

// The editor's stand-in address for a rich text link to a file. The server
// renders a stored `attrs.fileId` as an anchor to this plus the id, and
// `cms-form.ts` reads such an anchor back as the id: a file link stores no
// URL, because a replace gives the file a new one.
export const FILE_LINK_PREFIX = "#cms-file-";

// A video upload's body is the file itself, not a form around it, so that the
// server can write it to the disk as it arrives. Its name travels beside it in
// this header, percent-encoded because a header holds only ASCII.
export const UPLOAD_NAME_HEADER = "X-Upload-Name";
