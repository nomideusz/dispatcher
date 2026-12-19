---
name: Dispatcher
description: A dispatch office's docket book for a Railway template catalog. Navy ink and hairline rules on docket paper.
colors:
  docket-paper: "#f6f4ee"
  navy-ink: "#1d2433"
  ink-light: "#4b5366"
  carbon: "#e8e1cf"
  carbon-well: "#ece6d7"
  hairline: "#cdc7b6"
  field-rule: "#a9a493"
  top-sheet: "#fbfaf6"
  action-blue: "#1f56a3"
  held-red: "#b23a2e"
  running-green: "#2d6a4f"
  caution-ochre: "#7d560c"
  series-teal: "#2e7d8c"
  series-ochre: "#9a6b12"
  series-plum: "#8a4f86"
  series-other: "#8b8574"
  carbon-copy-ground: "#141a26"
  carbon-copy-ink: "#f1ede3"
  carbon-copy-ink-light: "#bcc0c9"
  carbon-copy-tray: "#222b3d"
  carbon-copy-rule: "#354057"
  carbon-copy-sheet: "#1c2433"
  carbon-copy-bar: "#0d121b"
  carbon-copy-action: "#8db8f2"
  carbon-copy-held: "#ec8a7e"
  carbon-copy-running: "#6fbf97"
typography:
  display:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "2.125rem"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "IBM Plex Sans Condensed, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 600
    lineHeight: 1.25
  title:
    fontFamily: "IBM Plex Sans Condensed, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.4
  subtitle:
    fontFamily: "IBM Plex Sans Condensed, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.375
  body:
    fontFamily: "IBM Plex Sans Condensed, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.43
  figure:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "0.875rem"
    fontWeight: 400
    letterSpacing: "-0.02em"
  label:
    fontFamily: "IBM Plex Sans Condensed, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.33
  stamp:
    fontFamily: "IBM Plex Sans Condensed, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 700
    letterSpacing: "0.06em"
rounded:
  none: "0px"
spacing:
  hair: "2px"
  xs: "4px"
  sm: "12px"
  md: "16px"
  lg: "20px"
  xl: "24px"
  gutter: "32px"
  shell-lg: "40px"
components:
  button-primary:
    backgroundColor: "{colors.action-blue}"
    textColor: "{colors.top-sheet}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "0 10px"
    height: "32px"
  button-secondary:
    backgroundColor: "{colors.carbon}"
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.none}"
    padding: "0 10px"
    height: "32px"
  button-ghost:
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.none}"
    padding: "0 10px"
    height: "32px"
  button-ghost-hover:
    backgroundColor: "{colors.carbon-well}"
  range-toggle:
    backgroundColor: "{colors.carbon-well}"
    textColor: "{colors.ink-light}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "2px"
  range-toggle-active:
    backgroundColor: "{colors.docket-paper}"
    textColor: "{colors.navy-ink}"
    height: "28px"
  nav-bar:
    backgroundColor: "{colors.navy-ink}"
    textColor: "{colors.docket-paper}"
    height: "56px"
  docket-cell:
    backgroundColor: "{colors.docket-paper}"
    textColor: "{colors.navy-ink}"
    typography: "{typography.display}"
    rounded: "{rounded.none}"
    padding: "16px 20px"
  held-tray:
    backgroundColor: "{colors.carbon}"
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.none}"
    padding: "14px 20px"
  dialog:
    backgroundColor: "{colors.top-sheet}"
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.none}"
    padding: "16px"
  text-field:
    textColor: "{colors.navy-ink}"
    typography: "{typography.figure}"
    rounded: "{rounded.none}"
    padding: "0 12px"
    height: "36px"
---

# Design System: Dispatcher

<!-- impeccable:design-map -->
Name: Dispatcher
Colors: primary: action-blue #1f56a3; secondary: held-red #b23a2e; tertiary: caution-ochre #7d560c; neutral: docket-paper #f6f4ee; primary: carbon-copy-action #8db8f2; secondary: running-green #2d6a4f (+20 more in the sidecar)
Fonts: IBM Plex Mono (display, figure); IBM Plex Sans Condensed (headline, title, subtitle, body, label, stamp)
Type sizes: display 2.125rem, headline 1.75rem, title 1.25rem, subtitle 1rem, body 0.875rem, figure 0.875rem, label 0.75rem, stamp 0.875rem
Spacing: hair 2px, xs 4px, sm 12px, md 16px, lg 20px, xl 24px, gutter 32px, shell-lg 40px
Radius: none 0px
North Star: "The Dispatch Docket"
Rules:
- The Ink, Not Grey Rule. Secondary text is navy ink set lighter (#4b5366), never a neutral grey.
- The One Meaning Rule. Blue means "press this".
- The Carbon Column Rule. If it is a number or a code, set it in Plex Mono.
- The Carbon, Not Shadow Rule. To set something apart, put it on carbon or box it with a hairline.
Don't:
- Don't build KPI cards or put a chart in the hero.
- Don't add drop shadows or rounded corners to any resting surface.
- Don't use neutral grey for secondary text.
- Don't use action blue for anything that cannot be pressed, or held red for anything that is not held or broken.
- Don't put a small uppercase eyebrow above a heading.
- Don't use Railway's train logo or wordmark.
Do:
- Do set every figure and template code in IBM Plex Mono at -0.02em.
- Do open each section with a 20px title, a short plain description and a full-ink 1px rule.
- Do group things with hairline-boxed cells (1px gaps over the hairline color) or a carbon tray.
- Do keep held red for what needs a person now, and send chores to caution ochre.
- Do keep every corner square (0px).
- Do give dialogs the top-sheet tone with a navy scrim at 40%.
- Do say "Withdrawn" for money taken out of Railway and "balance" for kickback still waiting there; "paid" is what a payer did.
- Do follow a one-press move (shortlist, skip) with a status line and Undo, not a confirm dialog.
Components (14): Buttons, Chips (filters), Range Toggle, Navigation, Docket Strip (signature), Held Tray (signature), Consignment Table, Primary Button, Ghost Button, Filter Chips, Text Field, Navy Bar, Docket Strip, Held Tray
Map: web/src/routes/protected.tsx
Map: web/src/components/page.tsx
Map: web/src/components/ui/table.tsx
Full: .impeccable/design-full.md (read a section when you need its detail)
