import { writeFileSync } from "node:fs";
import { yaml } from "../src/manifest.ts";

writeFileSync(new URL("../miners/quill.yaml", import.meta.url), yaml());
