// The naming rule and the door's refusals, where they are decided.
import { expect, test, vi } from "vitest";
import { birthRecord, untitledName } from "./new-record.ts";

test("the first untitled name this shelf does not answer to", () => {
  expect(untitledName([])).toBe("untitled");
  expect(untitledName(["untitled"])).toBe("untitled-2");
  expect(untitledName(["untitled", "untitled-2", "untitled-3"])).toBe("untitled-4");
  // A gap is filled rather than skipped: the number is not a count of records ever made.
  expect(untitledName(["untitled", "untitled-3"])).toBe("untitled-2");
});

const answer = (status: number, body: unknown) => Promise.resolve({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
} as Response);

test("a birth asks the lifecycle door and reports the name it was given", async () => {
  const calls: [string, RequestInit | undefined][] = [];
  const doFetch = vi.fn((url: RequestInfo | URL, init?: RequestInit) => {
    calls.push([String(url), init]);
    return answer(201, { name: "notebook", custody: "held" });
  });
  const born = await birthRecord("http://127.0.0.1:9388", "julian", "notebook", doFetch as unknown as typeof fetch);
  expect(born).toEqual({ kind: "born", name: "notebook" });
  // NO SECOND DOOR: the same route the classic form posts to and zettel_create_record mirrors.
  expect(calls[0]![0]).toBe("http://127.0.0.1:9388/.well-known/zettel/records");
  expect(JSON.parse(String(calls[0]![1]!.body))).toEqual({ name: "notebook", seat: "julian" });
});

test("a refusal comes back as a sentence, and never as a name that was not born", async () => {
  const refused = await birthRecord("http://127.0.0.1:9388", "julian", "notebook",
    (() => answer(409, { error: 'a record named "untitled" is already on this shelf' })) as unknown as typeof fetch);
  expect(refused).toEqual({ kind: "refused", reason: 'a record named "untitled" is already on this shelf' });

  const unreachable = await birthRecord("http://127.0.0.1:9388", "julian", "notebook",
    (() => Promise.reject(new Error("connection refused"))) as unknown as typeof fetch);
  expect(unreachable).toEqual({ kind: "refused", reason: "connection refused" });

  const nameless = await birthRecord("http://127.0.0.1:9388", "julian", "notebook",
    (() => answer(201, { custody: "held" })) as unknown as typeof fetch);
  expect(nameless).toEqual({ kind: "refused", reason: "the birth returned no record name" });
});
