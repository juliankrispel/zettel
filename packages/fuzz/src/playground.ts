import { pid, text, marker, doc, spliceAt, tx, apply, materialize } from "@zettel/model";
import { project } from "@zettel/test-islands/bound";

const base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hello"));
const alice = tx({ origin: "alice", peer: "alice" }, spliceAt(base, 6, 0, [text(pid("alice", 0), " world")]));
const bob = tx({ origin: "bob", peer: "bob" }, spliceAt(base, 1, 5, undefined, undefined, undefined, pid("bob", 900))); // delete "hello"

console.log("base:      ", JSON.stringify(materialize(base)));
console.log("alice⊕bob: ", JSON.stringify(materialize(apply(apply(base, alice), bob))));
console.log("bob⊕alice: ", JSON.stringify(materialize(apply(apply(base, bob), alice))));
console.log("tree:      ", JSON.stringify(project(apply(base, alice)), null, 2));
