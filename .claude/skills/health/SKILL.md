---
name: health
description: Work on Dispatcher template health. Use when the owner says "/health", "check health", "fix health", or asks which template to fix first. For Railway templates in the Dispatcher catalog, not general service health checks.
---

# Health

Health holds search position, and position drives new projects, so this comes first. Search sorts health in bands, not on a slope: exactly 100, then 75–99 as one band, then unscored, then under 75 (`docs/research/railway-search-ranking.md`). So under 75 costs the most: it sorts below listings with no score at all, and often below rivals a tier or two lower (exact-name Claude Code at 50 was #22 for "claude code"). 99 is worth no more than 75 until it reaches 100. The score counts the deploys made from a template in the last 31 days, the latest 25 at most, and reads each one's state now (measured 11 Dec over every template's hourly history). Running instances don't enter into it: Alpine KDE had 71 running and a score built on 1 deploy. So a template with no deploy in the last 31 days has no score, and our own held deploys don't start one (tested 8–9 Nov): they count only once someone else's deploy is counted.

**Pace decides what a score means** (measured 16 Nov over 207 templates). The score covers at most the 25 latest deploys. "To 25" is the days a template takes to collect 25 new projects at its last 14 days' pace.
- **Fast (to 25 within 31 days):** all 25 count, and new deploys set the score. One bad deploy costs 4 points and ages out once 25 newer ones replace it. A fix shows within days.
- **Slow (over 31 days):** only the deploys of the last 31 days count, fewer than 25, so each is worth more and health moves in odd steps (1 of 4 is 25 points). It moves when a new deploy lands, when a counted one goes down, is deleted or goes to sleep, and when one turns 31 days old and leaves. A healthy deploy leaving beside a failing one lowers the score with nothing going wrong: Alpine KDE went 93, 92, 91, 90, 89, 88, 86 that way in November. A failing deploy costs for exactly 31 days, and a push never reaches it (pushes don't redeploy deployers' instances, measured 10 Nov). The score may not see 5 new projects for months.
- **The spiral:** a fast template that slips loses rank, rank brings fewer new projects, and it turns slow, where the score is hard to win back. So catch fast ones first.

## Steps

1. Run `python3 -I .claude/skills/routine/check.py --only health` (`python` on Windows, where `python3` is the Store alias). If dispatcherctl says the session expired, ask the owner to run `! dispatcherctl login`.
2. Pick in this order:
   1. **Still fixable**, printed first: fast templates short of 100. Each line ends with what to do:
      - "new deploys failing, canary a fresh deploy now": points lost in the hours new projects arrived, the most urgent.
      - "deploys already in the score went down or left it": points lost in hours with no new project, while new deploys came up healthy around them. Not a first-boot defect: it ages out like the line below, so canary only when it repeats.
      - "about 1 new deploy in N fails": all 25 replaced and misses remain, so read the recent failed deploys for a pattern.
      - "ages out": a few old misses that healthy new deploys will push out, so leave it.
   2. **Under 75, earning**, by the **Health** bullet in `.claude/skills/routine/SKILL.md`. That bullet covers the order, the `fix pushed` rule and when a fix didn't hold. A line that says "fell under N% (its low around the fix) with no new projects" is back on the list despite its fix: deploys made before the fix went down or left the score, which that fix didn't address. A line that says "came 31d after a project arrived" is the harmless kind: healthy deploys left the count while failing ones stayed, nothing went down, and there is no defect to hunt. The floor is the lowest reading on the fix day and the day before, because a score that swings hour to hour can read high on the last sample before a fix.
   3. **Past those**, pick by what reaching exactly 100 wins in search: the research's table of health fixes (`docs/research/railway-search-ranking.md`, "Where we stand"), e.g. Hermes Agent Dashboard, Evolution API, Postiz and Twenty CRM.
3. Before hunting a bug, read the template's hours. The Health page's One template view (`/health?t=ID#detail`) shows hourly health beside new projects per day, To 25 over time, every move with what moved in that hour, and its search positions. `dispatcherctl get "/api/analytics/templates/ID/projects?days=30"` gives the same rows.
   - **A move in an hour a new project arrived** is that deploy.
   - **A move with no new project** is a deploy already in the score changing state (down, deleted, asleep), or one leaving the score 31 days after it was made. The One template view marks the second kind "a deploy turned 31 days old", and the check and the page say when most of a fall was that.
   - **A single 4-point drop** that holds while new deploys keep arriving healthy is one user's deploy that will age out, not a template defect.
   - **A score that keeps rising for an hour or a few and falling back**, in hours with no new project, is one deployer's instance asleep and waking when used. Free plan services sleep after 5 to 10 minutes with no outbound traffic, and a sleeping one leaves the score until it wakes (tested 11 Dec on a held Laya deploy: 75 → 67, 3 of 4 became 2 of 3), so the score swings between what the other deploys make it and what they make with it (seen on Wealthfolio, Laya and Owncast). The check and the Health page mark it "rose and fell back Nx". No push fixes it and no canary of ours shows it, because a paid workspace never sleeps.
4. Find the root cause where the failure lives.
   - **Fast templates, and falls with new projects:** look at first boot. Check pending upgrades and their changelogs for the symptom, then read logs and memory on a fresh deploy.
   - **Slow templates falling with no new projects:** first rule out deploys turning 31 days old (step 3): that needs no fix. Otherwise look at what takes a deploy down in its first 31 days, such as memory growth or a filling disk. What happens to an instance after day 31 can't touch the score. Use a held canary (`HOLD=1`) left up for hours, with memory read from Railway's metrics on this machine (see the Windows tooling memory).
   - **Either way,** Railway can show SUCCESS while the app is dead inside the container.
5. Make the fix in `~/dev/railway-templates/<dir>` and canary it. Don't canary remote desktops, cloud browsers, shell or SSH boxes, or anything with an sshd in our workspace (frozen 2026-11-30): Railway's rules ban SSH daemons and remote desktops, and a restriction would hit every template we publish. Their scores drop when new deploys fail on other people's accounts, which our canaries can't show, so leave those templates to age out. Before pushing, state what you found and what the push changes, and wait for the owner's OK unless the request already said to go ahead: a push to main notifies every deployer.
6. After pushing, record it with `dispatcherctl fixed ID YYYY-MM-DD`. Judge it by pace.
   - **Fast template:** 5 new projects since the fix decide it.
   - **Slow template:** the check says "verify with a held canary, not the score". The canary staying healthy for as long as the instances used to fail is the evidence. The score follows as the failing deploys turn 31 days old and leave and new ones arrive: 31 days after the push, every deploy it counts was made after the fix.
