import assert from "node:assert/strict";
import { test } from "node:test";
import type { HealthSeries, TimelineTemplate } from "~/queries/analytics";
import { healthGrid } from "./health-grid";

const t = (templateId: string, running: number) => ({ templateId, running }) as TimelineTemplate;
const s = (templateId: string, health: (number | null)[]) => ({ templateId, health });

test("Rows come in the order they fell and every scored template counts in the day's falls", () => {
  const { rows, falls } = healthGrid([t("late", 9), t("early", 1), t("small", 5), t("rose", 5)], {
    days: ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"],
    templates: [
      s("late", [100, 100, null, 60]),
      s("early", [100, 70, 70, 100]),
      s("small", [100, 90, 90, 90]),
      s("rose", [10, 50, 90, 100]),
      s("gone", [100, 0, 0, 0]),
    ],
  } as HealthSeries);
  assert.deepEqual(rows.map((r) => [r.t.templateId, r.fellOn, r.fall, r.now]), [["early", 1, 30, 100], ["late", 3, 40, 60]]);
  assert.deepEqual(falls.map((f) => f.map((x) => x.templateId)), [[], ["early", "small"], [], ["late"]]);
});
