import { doc, marker, materialize, pid } from "@zettel/model";
import { mount } from "../src/index.js";
import { probe, type MountProbe } from "../src/testing.js";
import { schemaOf } from "../../editor/src/index.js";
import { kit } from "../../kit/src/index.js";

// The markdown typing rules in a real browser: the kit's keys on one empty paragraph. A separate
// page so it cannot perturb the other pages' suites. See ../e2e/typing.e2e.ts. Mounted with
// view-dom's `mount`, as `createEditor(kit)` mounts, so the e2e can read the probe's `escapes()`.
const schema = schemaOf(kit);
const handle = mount(document.getElementById("editor")!, doc(marker(pid("user", 0), schema.textBlock)), {
  peer: "user", schema, views: kit.views, keys: kit.keys, paste: kit.paste,
});

(window as unknown as { __editor: typeof handle }).__editor = handle; // for the e2e
(window as unknown as { __probe: MountProbe }).__probe = probe(handle);
(window as unknown as { __materialize: () => string }).__materialize = () => materialize(handle.getDoc());
