// Characters that make one field read as several lines or reorder what a reader sees: C0 controls, DEL,
// the Unicode line and paragraph separators, and the bidi embedding, override and isolate controls.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const UNSAFE_TEXT_RUNS = new RegExp(`${UNSAFE_TEXT.source}+`, "g");

export function hasUnsafeText(value: string): boolean {
  return UNSAFE_TEXT.test(value);
}

/** One line for a person to read: each run of unsafe characters becomes a space. */
export function stripUnsafeText(value: string): string {
  return value.replace(UNSAFE_TEXT_RUNS, " ");
}
