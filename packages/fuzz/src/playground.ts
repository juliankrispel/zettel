import { pid, text, marker, doc, spliceAt, tx, apply, rebase, materialize } from "@zettel/model";
import { project } from "@zettel/projection";

const base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hello"));
const alice = tx({ origin: "alice", agent: "alice" }, spliceAt(base, 6, 0, [text(pid("alice", 0), " world")]));
const bob = tx({ origin: "bob", agent: "bob" }, spliceAt(base, 1, 5, undefined, undefined, undefined, pid("bob", 900))); // delete "hello"

console.log("base:      ", JSON.stringify(materialize(base)));
console.log("alice⊕bob: ", JSON.stringify(materialize(apply(apply(base, alice), rebase(bob, alice)))));
console.log("bob⊕alice: ", JSON.stringify(materialize(apply(apply(base, bob), rebase(alice, bob)))));
console.log("tree:      ", JSON.stringify(project(apply(base, alice)), null, 2));
