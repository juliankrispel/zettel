// Driver for the unref gate in butler-hold.test.ts. It holds a butler and then simply RETURNS.
// If `holdButler`'s socket were ref'd, node would stay alive on it and this process would never
// exit -- so "this process exited by itself" IS the assertion. That property is what makes G-2
// (a SIGKILLed `zettel edit` hands the butler back its countdown) true by construction rather
// than by remembering to call release().
import { holdButler } from "../src/butler-hold.ts";

const url = process.argv[2];
if (url === undefined) throw new Error("usage: hold-unref-driver.ts <butlerUrl>");

const hold = await holdButler(url);
if (!hold.ok) {
  console.error(`hold failed: ${hold.failure}: ${hold.reason}`);
  process.exit(3);
}
console.log("held");
