/**
 * WHAT A STUB IS ALLOWED TO KNOW ABOUT A REQUEST: its parsed path, and never its raw text.
 *
 * Every fetch stub in this suite used to route on `href.includes("/roster")`. That reads like a
 * routing decision and is actually a substring search, which makes it blind to the two things the
 * suite most needs to see:
 *
 *   1. A PREFIX CHANGE. `one-window-many-documents` moves every route under the document's name --
 *      `/roster` becomes `/<name>/roster`. A stub matching on `includes` stays green through that
 *      migration, so the whole translation would be unverifiable: the tests would pass whether the
 *      CLI asked for the right document or no document at all.
 *
 *   2. QUERY-BEFORE-PATH, which has already shipped here once. `${butler}?slow` + `/roster` is the
 *      string `http://host?slow/roster`, which parses to pathname "/" with search "?slow/roster" --
 *      it never reaches a `/roster` handler. `reply-mentions.test.ts` records the incident: a test
 *      meant to prove a slow roster does not block a reply was landing on the stub's 404 branch and
 *      passing for the wrong reason. `includes("/roster")` is TRUE for that broken string, so the
 *      search cannot tell a correct URL from the defect. The new shape has TWO joins where the old
 *      had one (`${server}` + `/${name}` + `/roster`), so the odds get worse, not better.
 *
 * Parsing answers both, because a URL parser is the same thing the server uses. A wrong prefix is a
 * path that does not match; the query-before-path bug is pathname "/". Both fall through to the
 * stub's 404 and redden the test that was asking.
 */

import { resolve } from "node:path";
import { candidatesFor } from "../src/shelf.ts";

/**
 * The name a butler serves `dir` under, and therefore the prefix every route in this suite carries.
 *
 * Derived, never spelled out: a fixture directory is `mkdtemp`ed, so its name is not knowable when
 * the test is written, and a hard-coded one would be a second rule that could disagree with the
 * server's. `createButler` names itself through `candidatesFor` (server.ts) and `zettel edit`
 * builds its base URL through the same call (edit.ts) -- this is that call, so a test asking
 * `/${docName(dir)}/roster` is asking wherever those two agree to answer.
 */
export const docName = (dir: string): string => candidatesFor(resolve(dir))[0]!;

/** The one place that unpacks fetch's three-shaped argument. */
export const hrefOf = (url: string | URL | Request): string =>
  typeof url === "string" ? url : url instanceof URL ? url.href : url.url;

/**
 * The request's path, parsed.
 *
 * The base is what lets one helper serve both callers: browser-style stubs are handed an absolute
 * href (the base is ignored), while `node:http` handlers get a server-relative `req.url` like
 * "/roster?x". `stub.invalid` is the reserved TLD, so a base that ever leaked into a real request
 * cannot resolve to anything.
 */
export const routeOf = (url: string | URL | Request): string =>
  new URL(hrefOf(url), "http://stub.invalid").pathname;
