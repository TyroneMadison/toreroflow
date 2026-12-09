/*
 * Runnable check: `pnpm --filter @toreroflow/desktop test`.
 * W3 moves and order, and who the signed-in principal is.
 */
import { moveId, principalFrom, queueOrder } from "./workflow";

function eq(actual: unknown, expected: unknown, message: string) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${message}\n  expected: ${e}\n  actual:   ${a}`);
}

const jwt = (payload: object) => `x.${btoa(JSON.stringify(payload))}.y`;
eq(principalFrom("owner", jwt({ sub: "u" })), { role: "owner" }, "the operator");
eq(principalFrom("owner", jwt({ role: "bot", bot: "polly" })), { role: "bot", bot: { name: "polly", fullAccess: true } }, "Polly has full access");
eq(principalFrom("owner", jwt({ role: "bot", bot: "nova" })), { role: "bot", bot: { name: "nova", fullAccess: false } }, "another bot does not");
eq(principalFrom("viewer", null), { role: "viewer" }, "a viewer");

// ---- W3 ----
eq(moveId(["a", "b", "c", "d"], "c", 0), ["c", "a", "b", "d"], "move to the top");
eq(moveId(["a", "b", "c"], "a", 2), ["b", "c", "a"], "move to the end");
eq(moveId(["a", "b"], "a", 99), ["b", "a"], "past the end clamps");
eq(moveId(["a", "b"], "z", 0), ["a", "b"], "an unknown id changes nothing");
const q = (id: string, priority: "rush" | "normal", position: number) => ({ id, draftId: id, priority, position, state: "queued" as const });
eq(queueOrder([q("a", "normal", 0), q("b", "rush", 1), q("c", "normal", 2)]).map((i) => i.id), ["b", "a", "c"], "rush goes first");

console.log("workflow checks passed");
