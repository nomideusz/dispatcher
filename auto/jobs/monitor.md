Run the daily Dispatcher routine check and write the report.

Follow `.claude/skills/routine/SKILL.md` steps 1–3: `python3 -I .claude/skills/routine/check.py`, then `--only payouts`, and answer in the skill's order (Proposals, Health, Since last check, Upgrades, Candidates, Search, Verdict), short, one recommendation per section.

Include the DAILY WATCH findings even on days when the weekly search review is not due. In Health, name listings that lost 100%. In Since last check, include every deployment spike with the net project change and usual daily count. In Search, lead with individual rank losses linked in time to health drops, even when another of our templates still ranks first. Give the keyword, positions and one confirmed rival if available. Distinguish new entrants from confirmed overtakes. Group related drops by template. Report missing observations and avoid guessing causes.

In Upgrades, name every template under SECURITY ADVISORIES that isn't flagged yet, running or not, with the advisory and the version that fixes it. A critical one also goes under "Needs you".

This run only reads. Do not build, publish, push, upgrade, rename, mark candidates, answer proposals, or set kind, origin, fixed, upgraded or urgent. Do not touch the checklist artifact (step 4). If something needs doing, say what and why in the report; another job or the owner does it.

Start the report with a section "Needs you" listing only what the owner has to decide or do today (a failed payout, new deploys failing on a fast template, an expired login, a draft waiting for approval: `auto/approve` in this repo prints those). Write "Nothing." when that is the case. Then the sections.

A waiting proposal whose note starts with "Scout" was found and judged by the scout job, and its reply is the verdict: list it with that reply, don't evaluate it again. `auto/reports/` holds the latest scout report if you need the reasoning.

If `dispatcherctl` says the session expired, the whole report is that one fact and the command to fix it (`~/go/bin/dispatcherctl login`).

If a PushNotification tool is available, send one line at the end: the "Needs you" items, or "Routine check: nothing needs you".
