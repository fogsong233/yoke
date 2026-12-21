const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const weekdays = "sun mon tue wed thu fri sat".split(" ");

function field(input: string, min: number, max: number, names: string[] = []) {
  const ordinal = (value: string) => {
    const index = names.indexOf(value.toLowerCase());
    if (index >= 0) return index + min;
    if (!/^\d{1,2}$/.test(value)) throw Error("Invalid cron field");
    return Number(value);
  };
  const values = new Set<number>();
  for (const segment of input.split(",")) {
    const parts = segment.split("/");
    const [range, stepText] = parts;
    const step = stepText === undefined ? 1 : /^\d{1,2}$/.test(stepText) ? Number(stepText) : 0;
    if (parts.length > 2 || step < 1 || step > max - min + 1) throw Error("Invalid cron step");
    const ends = range.split("-");
    const from = range === "*" ? min : ordinal(ends[0]);
    const to =
      range === "*" || (stepText !== undefined && ends.length === 1) ? max : ordinal(ends.at(-1)!);
    if (ends.length > 2 || from < min || to > max || from > to) throw Error("Invalid cron range");
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

export function compileCron(expression: string) {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw Error("Cron requires five fields");
  const minutes = field(fields[0], 0, 59);
  const hours = field(fields[1], 0, 23);
  const days = field(fields[2], 1, 31);
  const month = field(fields[3], 1, 12, months);
  const week = field(fields[4], 0, 7, weekdays);
  const bothDays = fields[2].startsWith("*") || fields[4].startsWith("*");
  return (date: Date) => {
    const weekday = date.getUTCDay();
    const matchesWeek = week.has(weekday) || (weekday === 0 && week.has(7));
    const matchesDate = days.has(date.getUTCDate());
    return (
      minutes.has(date.getUTCMinutes()) &&
      hours.has(date.getUTCHours()) &&
      month.has(date.getUTCMonth() + 1) &&
      (bothDays ? matchesDate && matchesWeek : matchesDate || matchesWeek)
    );
  };
}
