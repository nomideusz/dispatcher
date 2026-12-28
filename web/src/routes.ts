import { type RouteConfig, index, layout, route } from "@react-router/dev/routes";

export default [
  layout("routes/protected.tsx", [
    index("routes/analytics.tsx"),
    route("templates", "routes/templates.tsx"),
    route("impact", "routes/impact.tsx"),
    route("health", "routes/health.tsx"),
    route("upgrades", "routes/upgrades.tsx"),
    route("patterns", "routes/patterns.tsx"),
    route("popular", "routes/popular.tsx"),
    route("candidates", "routes/candidates.tsx"),
    route("search", "routes/search.tsx"),
    route("race", "routes/race.tsx"),
    route("research", "routes/research.tsx"),
    route("decide", "routes/decide.tsx"),
    route("payouts", "routes/payouts.tsx"),
    route("automation", "routes/automation.tsx"),
  ]),
] satisfies RouteConfig;
