import test from "node:test";
import { exerciseRowPreview } from "./row-preview.fixture.mjs";

test("row.insert previews a real Issue branch for its RDB member and keeps the original untouched", (t) =>
  exerciseRowPreview(t));
