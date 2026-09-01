// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { imageFilesFromTransfer, imageSourcesFromHtml, installImageIngest, uploadImage } from "./image-ingest.ts";

const hash = "a".repeat(64);
const transfer = (files: File[], values: Record<string, string> = {}): DataTransfer => ({
  files,
  getData: (type: string) => values[type] ?? "",
} as unknown as DataTransfer);

const clipboardEvent = (data: DataTransfer): ClipboardEvent => {
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", { value: data });
  return event;
};

describe("browser image ingestion", () => {
  test("filters transfer files to the formats accepted by the record", () => {
    const png = new File(["png"], "diagram.png", { type: "image/png" });
    const svg = new File(["svg"], "diagram.svg", { type: "image/svg+xml" });
    expect(imageFilesFromTransfer(transfer([png, svg]))).toEqual([png]);
  });

  test("extracts pasted HTML images in order with their alt text", () => {
    expect(imageSourcesFromHtml('<p>before<img src="data:image/png;base64,YQ==" alt="Map"><img src="https://example.test/chart.jpg"></p>'))
      .toEqual([
        { src: "data:image/png;base64,YQ==", alt: "Map" },
        { src: "https://example.test/chart.jpg", alt: "" },
      ]);
  });

  test("leaves copied record assets to the editor's lossless HTML paste", () => {
    const asset = `assets/${"a".repeat(64)}.png`;
    expect(imageSourcesFromHtml(`<img src="/${asset}" alt="local"><img src="https://example.com/remote.png" alt="remote">`))
      .toEqual([{ src: "https://example.com/remote.png", alt: "remote" }]);
  });

  test("uploads an image as bytes and validates the returned content-addressed path", async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      expect(init?.headers).toEqual({ "content-type": "image/png" });
      return new Response(JSON.stringify({ path: `assets/${hash}.png`, mime: "image/png", bytes: 3 }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    });
    await expect(uploadImage("http://butler.test/", new Blob(["png"], { type: "image/png" }), fetchMock))
      .resolves.toEqual({ path: `assets/${hash}.png`, mime: "image/png", bytes: 3 });
    expect(fetchMock).toHaveBeenCalledWith("http://butler.test/asset", expect.objectContaining({ body: expect.any(Blob) }));
  });

  test("pasting multiple image files uploads and inserts them in clipboard order", async () => {
    const host = document.createElement("div");
    const inserted: string[] = [];
    const anchors: Array<string | undefined> = [];
    const pending: string[] = [];
    const settled: string[] = [];
    let finish!: () => void;
    const done = new Promise<void>((resolve) => { finish = resolve; });
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const blob = init?.body as Blob;
      const ext = blob.type === "image/jpeg" ? "jpg" : "png";
      return new Response(JSON.stringify({ path: `assets/${hash}.${ext}`, mime: blob.type, bytes: blob.size }), { status: 201 });
    });
    installImageIngest({
      host,
      butler: () => "http://butler.test",
      fetch: fetchMock,
      getInsertionAnchor: () => "original-block",
      onPending: (image) => pending.push(`${image.id}:${image.alt}`),
      onSettled: (id) => {
        settled.push(id);
        if (settled.length === 2) finish();
      },
      onInsert: (image, alt, afterBlock) => {
        anchors.push(afterBlock);
        inserted.push(`${alt}:${image.path}`);
        return `inserted-${inserted.length}`;
      },
      onError: (error) => { throw error; },
    });
    const event = clipboardEvent(transfer([
      new File(["one"], "first.png", { type: "image/png" }),
      new File(["two"], "second.jpg", { type: "image/jpeg" }),
    ]));
    host.dispatchEvent(event);
    await done;
    expect(event.defaultPrevented).toBe(true);
    expect(pending).toEqual(["image-upload-1:first", "image-upload-2:second"]);
    expect(inserted).toEqual([`first:assets/${hash}.png`, `second:assets/${hash}.jpg`]);
    expect(anchors).toEqual(["original-block", "inserted-1"]);
    expect(settled).toEqual(["image-upload-1", "image-upload-2"]);
  });

  test("pasted HTML keeps ordinary text handling and ingests each embedded image", async () => {
    const host = document.createElement("div");
    const inserted: string[] = [];
    let finish!: () => void;
    const done = new Promise<void>((resolve) => { finish = resolve; });
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method !== "POST") return new Response("pixels", { headers: { "content-type": "image/png" } });
      return new Response(JSON.stringify({ path: `assets/${hash}.png`, mime: "image/png", bytes: 6 }), { status: 201 });
    });
    installImageIngest({
      host,
      butler: () => "http://butler.test",
      fetch: fetchMock,
      onInsert: (_image, alt) => { inserted.push(alt); finish(); },
      onError: (error) => { throw error; },
    });
    const event = clipboardEvent(transfer([], {
      "text/plain": "caption text",
      "text/html": '<p>caption text<img src="data:image/png;base64,cGl4ZWxz" alt="Chart"></p>',
    }));
    host.dispatchEvent(event);
    await done;
    expect(event.defaultPrevented).toBe(false);
    expect(inserted).toEqual(["Chart"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
