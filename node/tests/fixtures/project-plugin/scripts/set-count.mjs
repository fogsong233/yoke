import { readFileSync } from "node:fs";

const { value, widget } = JSON.parse(readFileSync(0, "utf8"));
const count = (widget.data?.count ?? 0) + (value?.step === 2 ? 2 : 1);
console.log(JSON.stringify({ data: { count } }));
