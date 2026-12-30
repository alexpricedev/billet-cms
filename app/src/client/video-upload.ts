/**
 * Uploading a video: from a `video()` field, and from the Videos screens.
 *
 * This is part of the third recorded client exception (AGENTS.md), for the same
 * reason the image picker is: a video can take a minute to send, so the editor
 * needs its progress and a way to stop it, and to play it before saving. No
 * server-rendered form can do that.
 *
 * It stays small because the server renders everything. The field arrives with
 * both of its states in the page and the whole library in a `<select>`; this only
 * shows one state, hides the other and fills in the words. It talks to three
 * routes, `POST /cms/videos/upload`, `/cms/videos/:id/replace` and
 * `/cms/videos/captions`, and builds one element, an `<option>`, with its
 * `textContent`.
 *
 * What a field posts is the hidden id beside it, read by `cms-form.ts`.
 */

import { CSRF_HEADER, UPLOAD_NAME_HEADER } from "@shared/protocol";
import { messageFrom } from "./upload-shared";

/** One stored video, as the routes answer; `VideoOption` on the server. */
interface StoredVideo {
  id: string;
  name: string;
  url: string;
  meta: string;
  captions: string | null;
  /** What happened, which the video's own page turns into a message. */
  outcome: string;
}

const isStoredVideo = (value: unknown): value is StoredVideo => {
  if (typeof value !== "object" || value === null) return false;
  const video = value as Record<string, unknown>;
  return ["id", "name", "url", "meta", "outcome"].every(
    (key) => typeof video[key] === "string",
  );
};

const must = <T extends Element>(root: ParentNode, selector: string): T => {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`video upload: no ${selector}`);
  return found;
};

/** Uploads under way on this page. Leaving during one asks first. */
let sending = 0;

window.addEventListener("beforeunload", (event) => {
  if (sending > 0) event.preventDefault();
});

interface SendOptions {
  url: string;
  body: File | FormData;
  /** Which of the root's `data-*-csrf` tokens the route takes. */
  tokenKey: "uploadCsrf" | "captionsCsrf";
}

/**
 * The sending half: progress, cancel and the status line under `root`. Resolves
 * to the stored video, or to `null` when it was refused, failed or cancelled,
 * which the status line has already said.
 */
const createSender = (root: HTMLElement) => {
  const progress = must<HTMLElement>(root, "[data-video-progress]");
  const bar = must<HTMLProgressElement>(progress, "progress");
  const cancel = must<HTMLButtonElement>(root, "[data-video-cancel]");
  const status = must<HTMLElement>(root, "[data-video-status]");
  let current: XMLHttpRequest | null = null;

  const say = (message: string, failed = false): void => {
    status.textContent = message;
    status.toggleAttribute("data-failed", failed);
  };

  cancel.addEventListener("click", () => current?.abort());

  const attempt = (
    { url, body, tokenKey }: SendOptions,
    allowRetry: boolean,
  ): Promise<StoredVideo | null> =>
    new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      current = xhr;
      cancel.disabled = false;
      xhr.open("POST", url);
      xhr.setRequestHeader("Accept", "application/json");
      xhr.setRequestHeader(CSRF_HEADER, root.dataset[tokenKey] ?? "");
      if (body instanceof File) {
        xhr.setRequestHeader(UPLOAD_NAME_HEADER, encodeURIComponent(body.name));
        xhr.setRequestHeader("Content-Type", "application/octet-stream");
      }

      xhr.upload.addEventListener("progress", (event) => {
        if (!event.lengthComputable) return;
        const percent = Math.round((event.loaded / event.total) * 100);
        bar.value = percent;
        // Once it has all been sent, the server is checking and storing it.
        // Too late to cancel: stopping the request wouldn't stop that.
        if (percent === 100) {
          cancel.disabled = true;
          say("Checking the file…");
        }
      });

      const fail = (message: string): void => {
        say(message, true);
        resolve(null);
      };
      xhr.addEventListener("abort", () => {
        say("Upload cancelled.");
        resolve(null);
      });
      xhr.addEventListener("error", () =>
        fail("Couldn't upload this file. Check the connection and try again."),
      );
      xhr.addEventListener("load", () => {
        // An expired but authentic token comes back with a fresh one: spend it
        // once rather than making the editor reload and lose what they typed.
        const fresh =
          xhr.status === 403 ? xhr.getResponseHeader(CSRF_HEADER) : null;
        if (fresh && allowRetry) {
          root.dataset[tokenKey] = fresh;
          resolve(attempt({ url, body, tokenKey }, false));
          return;
        }
        let answer: unknown = null;
        try {
          answer = JSON.parse(xhr.responseText);
        } catch {
          // Not the route's own answer: a proxy's page, say.
        }
        if (xhr.status === 200 && isStoredVideo(answer)) resolve(answer);
        else fail(messageFrom(answer));
      });
      xhr.send(body);
    });

  const send = async (options: SendOptions): Promise<StoredVideo | null> => {
    if (current) return null;
    sending += 1;
    bar.value = 0;
    progress.hidden = false;
    say("Uploading…");
    try {
      return await attempt(options, true);
    } finally {
      current = null;
      sending -= 1;
      progress.hidden = true;
    }
  };

  /** Send a video, or say why this one can't be before any of it is sent. */
  const sendVideo = async (
    file: File,
    url: string,
  ): Promise<StoredVideo | null> => {
    if (file.size > Number(root.dataset.maxBytes)) {
      say(root.dataset.tooLarge ?? "", true);
      return null;
    }
    return send({ url, body: file, tokenKey: "uploadCsrf" });
  };

  return { say, send, sendVideo };
};

/** Take a file input's file and clear it, so the same file can be chosen again. */
const takeFile = (input: HTMLInputElement): File | null => {
  const file = input.files?.[0] ?? null;
  input.value = "";
  return file;
};

/** Every library list on the page: a video stored in one field is in them all. */
const eachLibrary = (use: (select: HTMLSelectElement) => void): void => {
  const roots: ParentNode[] = [document];
  // A list row or block added later is cloned from here.
  for (const template of Array.from(document.querySelectorAll("template"))) {
    roots.push(template.content);
  }
  for (const root of roots) {
    for (const select of Array.from(
      root.querySelectorAll<HTMLSelectElement>("[data-video-library]"),
    )) {
      use(select);
    }
  }
};

const rememberInLibraries = (video: StoredVideo): void =>
  eachLibrary((select) => {
    let option = Array.from(select.options).find(
      ({ value }) => value === video.id,
    );
    if (!option) {
      option = document.createElement("option");
      option.value = video.id;
      // First after the prompt: the newest is listed first.
      select.options[0]?.after(option);
    }
    option.textContent = video.name;
    option.dataset.url = video.url;
    option.dataset.meta = video.meta;
    if (video.captions) option.dataset.captions = video.captions;
    else delete option.dataset.captions;
    select.hidden = false;
  });

/** Wire the upload half of one `video()` field. */
const wireField = (root: HTMLElement): void => {
  const value = must<HTMLInputElement>(root, "[data-video-upload-id]");
  const chosen = must<HTMLElement>(root, "[data-video-chosen]");
  const choosePart = must<HTMLElement>(root, "[data-video-choose-part]");
  const player = must<HTMLVideoElement>(root, "[data-video-player]");
  const missing = must<HTMLElement>(root, "[data-video-missing]");
  const name = must<HTMLElement>(root, "[data-video-name]");
  const meta = must<HTMLElement>(root, "[data-video-meta]");
  const remove = must<HTMLButtonElement>(root, "[data-video-remove]");
  const choose = must<HTMLButtonElement>(root, "[data-video-choose]");
  const file = must<HTMLInputElement>(root, "[data-video-file]");
  const library = must<HTMLSelectElement>(root, "[data-video-library]");
  const captions = must<HTMLElement>(root, "[data-video-captions]");
  const captionsState = must<HTMLElement>(
    captions,
    "[data-video-captions-state]",
  );
  const language = must<HTMLSelectElement>(
    captions,
    "[data-video-captions-language]",
  );
  const captionsChoose = must<HTMLButtonElement>(
    captions,
    "[data-video-captions-choose]",
  );
  const captionsFile = must<HTMLInputElement>(
    captions,
    "[data-video-captions-file]",
  );
  const captionsRemove = must<HTMLButtonElement>(
    captions,
    "[data-video-captions-remove]",
  );
  const field = root.closest<HTMLElement>("[data-field]");
  const linkPart = field?.querySelector<HTMLElement>("[data-video-link-part]");
  const embed = field?.querySelector<HTMLElement>("[data-video-embed]");
  const { say, send, sendVideo } = createSender(root);

  const showCaptions = (label: string | null): void => {
    captionsState.textContent = label
      ? `Captions: ${label}.`
      : "No captions yet.";
    captionsRemove.hidden = label === null;
  };

  /** Show a video in the field, or the ways to choose one. The title is kept. */
  const show = (video: Omit<StoredVideo, "outcome"> | null): void => {
    value.value = video?.id ?? "";
    chosen.hidden = video === null;
    choosePart.hidden = video !== null;
    if (linkPart) linkPart.hidden = video !== null;
    if (embed) embed.hidden = video !== null;
    player.hidden = video === null;
    captions.hidden = video === null;
    missing.hidden = true;
    if (video) player.src = video.url;
    else {
      player.pause();
      player.removeAttribute("src");
      player.load();
    }
    name.textContent = video?.name ?? "";
    meta.textContent = video?.meta ?? "";
    showCaptions(video?.captions ?? null);
    // Setting a hidden input fires nothing, and the preview guard and the
    // field's error both wait for an `input` event.
    value.dispatchEvent(new Event("input", { bubbles: true }));
  };

  // Choosing a file or a language isn't an edit to the page; the video it ends
  // in is, and `show` announces that.
  for (const input of [file, captionsFile, language, library]) {
    input.addEventListener("input", (event) => event.stopPropagation());
    input.addEventListener("change", (event) => event.stopPropagation());
  }

  choose.addEventListener("click", () => file.click());
  file.addEventListener("change", async () => {
    const picked = takeFile(file);
    if (!picked) return;
    choose.disabled = true;
    library.disabled = true;
    const video = await sendVideo(picked, "/cms/videos/upload");
    choose.disabled = false;
    library.disabled = false;
    if (!video) return;
    rememberInLibraries(video);
    show(video);
    say(
      video.outcome === "reused"
        ? "The library already had this video, so it's that one."
        : "Uploaded.",
    );
    remove.focus();
  });

  library.addEventListener("change", () => {
    const option = library.selectedOptions[0];
    if (!option?.value) return;
    show({
      id: option.value,
      name: option.textContent ?? "",
      url: option.dataset.url ?? "",
      meta: option.dataset.meta ?? "",
      captions: option.dataset.captions ?? null,
    });
    library.value = "";
    say("");
    remove.focus();
  });

  remove.addEventListener("click", () => {
    show(null);
    say("");
    choose.focus();
  });

  const sendCaptions = async (
    fields: Record<string, string | File>,
    done: string,
  ): Promise<void> => {
    const body = new FormData();
    body.append("video", value.value);
    for (const [key, entry] of Object.entries(fields)) body.append(key, entry);
    const video = await send({
      url: "/cms/videos/captions",
      body,
      tokenKey: "captionsCsrf",
    });
    if (!video) return;
    rememberInLibraries(video);
    if (value.value === video.id) showCaptions(video.captions);
    say(done);
  };

  captionsChoose.addEventListener("click", () => captionsFile.click());
  captionsFile.addEventListener("change", () => {
    const picked = takeFile(captionsFile);
    if (!picked) return;
    if (picked.size > Number(root.dataset.maxCaptionsBytes)) {
      say("That captions file is too large.", true);
      return;
    }
    void sendCaptions(
      { language: language.value, captions: picked },
      "Captions saved.",
    );
  });
  captionsRemove.addEventListener("click", () => {
    void sendCaptions({ remove: "1" }, "Captions removed.");
  });
};

/** Wire an upload form on the Videos screens. */
const wireForm = (form: HTMLFormElement): void => {
  const file = must<HTMLInputElement>(form, "[data-video-file]");
  const submit = must<HTMLButtonElement>(form, 'button[type="submit"]');
  const { sendVideo } = createSender(form);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const picked = file.files?.[0];
    if (!picked || submit.disabled) return;
    submit.disabled = true;
    const video = await sendVideo(picked, form.dataset.url ?? "");
    submit.disabled = false;
    if (!video) return;
    // Open the video's own page, as the plain GET form this is.
    const outcome = document.createElement("input");
    outcome.type = "hidden";
    outcome.name = video.outcome;
    outcome.value = "1";
    form.append(outcome);
    form.action = `/cms/videos/${video.id}`;
    form.submit();
  });
};

const UNBOUND = ":not([data-video-bound])";

/** Bind every field and form on the page, each once. */
export const init = (): void => {
  for (const root of Array.from(
    document.querySelectorAll<HTMLElement>(`[data-video-upload]${UNBOUND}`),
  )) {
    root.dataset.videoBound = "";
    wireField(root);
  }
  for (const form of Array.from(
    document.querySelectorAll<HTMLFormElement>(`[data-video-send]${UNBOUND}`),
  )) {
    form.dataset.videoBound = "";
    wireForm(form);
  }
};

init();
// A list row or block is cloned into the page later; see `image-picker.ts`.
new MutationObserver((records) => {
  if (records.some(({ addedNodes }) => addedNodes.length > 0)) init();
}).observe(document.body, { childList: true, subtree: true });
