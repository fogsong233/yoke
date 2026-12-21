import { writeFileSync } from "node:fs";
import { MODEL_OPTIONS, LEGACY_MODELS } from "avionics/models";

const target = new URL("../../wire/src/model-catalog.json", import.meta.url);
const catalog = { models: MODEL_OPTIONS, legacy: LEGACY_MODELS };

writeFileSync(target, JSON.stringify(catalog, null, 2) + "\n");
