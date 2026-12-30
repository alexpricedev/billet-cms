import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToString } from "preact-render-to-string";
import { FieldControl } from "../server/components/cms/field-control";
import type { VideoLibrary } from "../server/components/cms/video-upload";
import { buildContent } from "./cms-form";
import { init } from "./video-upload";

// The markup is the server's own, so the two can't disagree about a hook.
const OLD = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Old film",
  url: "https://media.test/old.mp4",
  meta: "1:02 · 1920×1080 · 12.3 MB",
  captions: "English",
};
const NEW = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "New film",
  url: "https://media.test/new.mp4",
  meta: "0:10 · 640×360 · 900 KB",
  captions: null,
};
const library: VideoLibrary = {
  options: [OLD],
  uploadCsrfToken: "upload-token",
  captionsCsrfToken: "captions-token",
};

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  answer(status: number, body: unknown, fresh?: string): Promise<void>;
  progress(loaded: number, total: number): void;
}

let sent: Sent[] = [];
const RealXhr = globalThis.XMLHttpRequest;

class FakeXhr extends EventTarget {
  upload = new EventTarget();
  status = 0;
  responseText = "";
  private headers: Record<string, string> = {};
  private url = "";
  private fresh: string | null = null;
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  getResponseHeader() {
    return this.fresh;
  }
  abort() {
    this.dispatchEvent(new Event("abort"));
  }
  send(body: unknown) {
    sent.push({
      url: this.url,
      headers: this.headers,
      body,
      answer: async (status, answer, fresh) => {
        this.status = status;
        this.responseText = JSON.stringify(answer);
        this.fresh = fresh ?? null;
        this.dispatchEvent(new Event("load"));
        await Bun.sleep(0);
      },
      progress: (loaded, total) => {
        this.upload.dispatchEvent(
          Object.assign(new Event("progress"), {
            lengthComputable: true,
            loaded,
            total,
          }),
        );
      },
    });
  }
}

const render = (value: unknown = undefined): void => {
  document.body.innerHTML = `<form data-cms-form>${renderToString(
    <FieldControl
      field={{
        name: "clip",
        kind: "video",
        required: true,
        upload: true,
      }}
      value={value}
      videoLibrary={library}
      uploadCsrfToken="image-token"
    />,
  )}</form>`;
  init();
};

const $ = <T extends HTMLElement>(selector: string): T => {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`no ${selector}`);
  return found;
};
const content = () =>
  buildContent($<HTMLFormElement>("[data-cms-form]")) as Record<
    string,
    unknown
  >;
const status = () => $("[data-video-status]").textContent;

const pick = (selector: string, file: File): void => {
  const input = $<HTMLInputElement>(selector);
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
};
const click = (selector: string) => $(selector).click();
const title = (value: string) => {
  $<HTMLTextAreaElement>("[data-video-title]").value = value;
};

describe("a saved upload on a CMS with uploads off", () => {
  test("posts back unless a link replaces it", () => {
    document.body.innerHTML = `<form data-cms-form>${renderToString(
      <FieldControl
        field={{ name: "clip", kind: "video", required: true, upload: true }}
        value={{ provider: "upload", id: OLD.id, title: "Demo" }}
        uploadCsrfToken="image-token"
      />,
    )}</form>`;
    expect(document.querySelector("[data-video-upload]")).toBeNull();
    expect(content().clip).toEqual({
      provider: "upload",
      id: OLD.id,
      title: "Demo",
    });
    const url = "https://vimeo.com/76979871";
    $<HTMLInputElement>("[data-video-url]").value = url;
    expect(content().clip).toEqual({ url, title: "Demo" });
  });
});

describe("the video field's upload control", () => {
  beforeEach(() => {
    sent = [];
    globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
  });

  afterEach(() => {
    globalThis.XMLHttpRequest = RealXhr;
    document.body.innerHTML = "";
  });

  test("sends the file itself, shows progress, then plays it and keeps the title", async () => {
    render();
    title("How it works");
    let edits = 0;
    $("form").addEventListener("input", () => {
      edits += 1;
    });
    pick("[data-video-file]", new File(["bytes"], "Démo.mp4"));
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("/cms/videos/upload");
    expect(sent[0].body).toBeInstanceOf(File);
    expect(sent[0].headers).toMatchObject({
      "X-CSRF-Token": "upload-token",
      "X-Upload-Name": "D%C3%A9mo.mp4",
    });
    sent[0].progress(40, 100);
    expect($<HTMLProgressElement>("progress").value).toBe(40);
    expect($("[data-video-progress]").hidden).toBe(false);
    expect(edits).toBe(0);

    await sent[0].answer(200, { ...NEW, outcome: "uploaded" });
    expect($("[data-video-progress]").hidden).toBe(true);
    expect($<HTMLVideoElement>("[data-video-player]").src).toBe(NEW.url);
    expect($("[data-video-link-part]").hidden).toBe(true);
    expect(edits).toBe(1);
    expect(content().clip).toEqual({
      provider: "upload",
      id: NEW.id,
      title: "How it works",
    });
    // The library's list knows it now, for this field and any other.
    expect(
      Array.from(
        $<HTMLSelectElement>("[data-video-library]").options,
        (option) => option.textContent,
      ),
    ).toEqual(["Choose an uploaded video", "New film", "Old film"]);
  });

  test("a refusal says why and leaves the field as it was", async () => {
    render();
    pick("[data-video-file]", new File(["bytes"], "a.mp4"));
    await sent[0].answer(400, { errors: [{ message: "Export it again." }] });
    expect(status()).toBe("Export it again.");
    expect($("[data-video-chosen]").hidden).toBe(true);
    expect($<HTMLButtonElement>("[data-video-choose]").disabled).toBe(false);
  });

  test("a file over the limit is refused before any of it is sent", () => {
    render();
    $("[data-video-upload]").dataset.maxBytes = "3";
    pick("[data-video-file]", new File(["bytes"], "a.mp4"));
    expect(sent).toHaveLength(0);
    expect(status()).toContain("larger than 100 MB");
  });

  test("an expired token is spent once more with the fresh one", async () => {
    render();
    pick("[data-video-file]", new File(["bytes"], "a.mp4"));
    await sent[0].answer(403, {}, "fresh-token");
    expect(sent[1].headers["X-CSRF-Token"]).toBe("fresh-token");
    await sent[1].answer(403, { errors: [{ message: "Expired." }] }, "again");
    expect(sent).toHaveLength(2);
    expect(status()).toBe("Expired.");
  });

  test("cancel stops it", async () => {
    render();
    pick("[data-video-file]", new File(["bytes"], "a.mp4"));
    click("[data-video-cancel]");
    await Bun.sleep(0);
    expect(status()).toBe("Upload cancelled.");
    expect($("[data-video-progress]").hidden).toBe(true);
  });

  test("cancel is off once the whole file is sent, and back for the next one", async () => {
    render();
    const cancel = $<HTMLButtonElement>("[data-video-cancel]");
    pick("[data-video-file]", new File(["bytes"], "a.mp4"));
    sent[0].progress(50, 100);
    expect(cancel.disabled).toBe(false);
    sent[0].progress(100, 100);
    expect(cancel.disabled).toBe(true);
    await sent[0].answer(422, { issues: [{ message: "No." }] });
    pick("[data-video-file]", new File(["bytes"], "b.mp4"));
    expect(cancel.disabled).toBe(false);
  });

  test("an optional group nobody touched stays out of the content", () => {
    document.body.innerHTML = `<form data-cms-form>${renderToString(
      <FieldControl
        field={{
          name: "promo",
          kind: "group",
          required: false,
          fields: [
            { name: "clip", kind: "video", required: true, upload: true },
            { name: "cta", kind: "link", required: true },
          ],
        }}
        value={undefined}
        videoLibrary={library}
        uploadCsrfToken="image-token"
      />,
    )}</form>`;
    init();
    expect(content().promo).toBeUndefined();
  });

  test("a video from the library, then back to a link, without losing the title", () => {
    render({ url: "https://youtu.be/dQw4w9WgXcQ", title: "A talk" });
    const select = $<HTMLSelectElement>("[data-video-library]");
    select.value = OLD.id;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(content().clip).toEqual({
      provider: "upload",
      id: OLD.id,
      title: "A talk",
    });
    expect($("[data-video-captions-state]").textContent).toBe(
      "Captions: English.",
    );
    click("[data-video-remove]");
    expect(content().clip).toEqual({
      url: "https://youtu.be/dQw4w9WgXcQ",
      title: "A talk",
    });
  });

  test("captions go to the video, with their own token", async () => {
    render({ provider: "upload", id: OLD.id, title: "A talk" });
    expect($<HTMLVideoElement>("[data-video-player]").src).toBe(OLD.url);
    pick("[data-video-captions-file]", new File(["WEBVTT"], "a.vtt"));
    const body = sent[0].body as FormData;
    expect(sent[0].headers["X-CSRF-Token"]).toBe("captions-token");
    expect([body.get("video"), body.get("language")]).toEqual([OLD.id, "en"]);
    await sent[0].answer(200, {
      ...OLD,
      captions: "Welsh",
      outcome: "captioned",
    });
    expect($("[data-video-captions-state]").textContent).toBe(
      "Captions: Welsh.",
    );
  });

  test("a video since deleted says so and keeps its id until it is removed", () => {
    const gone = { provider: "upload", id: NEW.id, title: "A talk" };
    render(gone);
    expect($("[data-video-missing]").hidden).toBe(false);
    expect($("[data-video-player]").hidden).toBe(true);
    expect(content().clip).toEqual(gone);
  });
});
