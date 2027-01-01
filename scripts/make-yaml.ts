import { writeFileSync } from "node:fs";
import { yaml } from "../src/manifest.ts";

writeFileSync(new URL("../miners/quill.yaml", import.meta.url), yaml());
// Registered first, with one intent; the others are added once it is active.
writeFileSync(new URL("../miners/quill-start.yaml", import.meta.url), yaml("LANGUAGE_TRANSLATION_GENERAL"));
