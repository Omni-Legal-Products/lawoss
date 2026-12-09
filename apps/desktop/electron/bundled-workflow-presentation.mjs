import { createHash } from "node:crypto";

// Exact shipped SKILL.md bytes, checked against the real server bundles by regression tests.
// Update these only when the corresponding original bundled workflow changes.
const ORIGINALS = {
  "workflow-assistant-due-diligence": "19bb589e8c7677c2f5c5fe01251e3bd862ec97321779e3fa66af754aedc36293",
  "workflow-firm-knowledge": "cdef623146d2e38e72349e5a8bbc2e6384e465af29ead1c0097446afc0201054",
  // LAWOSS v0.3.26: upstream added the billing workflows to the shipped library.
  "workflow-invoice-setup": "27bfb489d1aa2a3f5a11da29c7ee11c8c3ffd77c935b164dc81585617e426c35",
  "workflow-suggest-timesheet": "e143c034e135797c99b4768c94832bb67a615d8f045395a13724be9138e0ccba",
};

export function nativeBundledDisplayId(name, raw, global) {
  if (!global || !Object.hasOwn(ORIGINALS, name)) return undefined;
  return createHash("sha256").update(raw).digest("hex") === ORIGINALS[name] ? name : undefined;
}
