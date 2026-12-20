import { RE2JS } from "re2js";

export function historyPattern(pattern: string, caseSensitive: boolean) {
  const invalid = () =>
    Error(
      "Use a valid RE2 pattern (up to 192 characters and 256 instructions). Lookaround and backreferences are unsupported.",
    );
  if (pattern.length > 192) throw invalid();
  // Bound expansion before compiling as well as checking the compiled program.
  let repeats = 1;
  for (const [, min, max] of pattern.matchAll(/\{(\d+)(?:,(\d*))?\}/g)) {
    repeats *= Math.max(1, Number(max || min));
    if (repeats > 256) throw invalid();
  }
  let re: RE2JS;
  try {
    re = RE2JS.compile(pattern, RE2JS.MULTILINE | (caseSensitive ? 0 : RE2JS.CASE_INSENSITIVE));
  } catch {
    throw invalid();
  }
  const size = re.programSize();
  if (size > 256) throw invalid();
  let chars = 4 * 1024 * 1024,
    work = 32 * 1024 * 1024;
  return (input: string) => {
    chars -= input.length + 1;
    work -= (input.length + 1) * size;
    if (chars < 0 || work < 0)
      throw Error("Regex budget exceeded. Narrow the session, time range or pattern.");
    return re.test(input);
  };
}
