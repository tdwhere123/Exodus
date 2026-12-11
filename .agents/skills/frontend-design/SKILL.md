---
name: frontend-design
description: Discover, explore, prototype, critique, and converge Exodus interface design, from one interaction to a whole surface. Use when a page or component needs better hierarchy, composition, typography, material, motion, or interaction; when exploring or comparing design directions; when building a design prototype in the Gallery lab; or when carrying a chosen design into production UI. Pair with frontend-engineering for ownership, lifecycle, and performance; use frontend-review for independent acceptance.
---

# Frontend design

A page where every component matches the tokens can still be mediocre. Following
the spec is the minimum, not the design work. Exodus wants interfaces that feel
made by someone with taste: calm, specific, carefully built, and alive to the
touch. This skill describes how to find real problems, explore better answers,
check them in the real medium, and keep what you learn.

**Explore freely, ship strictly.** In exploration you may question any current
layout, component structure, interaction model, material, spatial organization,
or motion language. Production work stays inside the contracts, tokens,
primitives, and quality gates.

## Read first

Always read [DESIGN.md](../../../.do-it/ui-ux/DESIGN.md). It is short: identity,
principles, interface contracts (§3, inviolable), confirmed taste (§4), the
current design (§5, replaceable), and open hypotheses (§6).

Load a reference only when the question at hand needs it:

| Reference                                                      | Read it when you need to reason about                                                     |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [space-and-type](references/space-and-type.md)                 | Composition, visual weight, hierarchy, density, semantic zoom, typography, CJK/Latin text |
| [light-and-form](references/light-and-form.md)                 | Light, shadow, elevation, material and glass, perceptual color, radius and curvature      |
| [motion-and-interaction](references/motion-and-interaction.md) | Springs, timing, choreography, continuity, interruption, direct manipulation, keyboard    |
| [perception-and-agency](references/perception-and-agency.md)   | Attention, cognitive load, latency, change blindness, agent state, trust, proactivity     |
| [techniques](references/techniques.md)                         | Which mechanism realizes an intent, its maturity in Electron and browsers, its cost       |
| [craft-cases](references/craft-cases.md)                       | How strong products and designers solved a similar problem, and how to borrow well        |
| [critique](references/critique.md)                             | Judging a design, comparing variants, or preparing evidence                               |
| [lab](references/lab.md)                                       | Running, adding, or retiring Gallery lab experiments                                      |

Read [web-ui.md](../../../docs/internals/web-ui.md) before touching production
implementation, and only the product specs relevant to the behavior involved.

## Calibrate depth

Match the work to the request. Do not run the whole loop on a label change, and
do not answer a core-experience question with a local polish.

| Request                                         | Expected depth                                                                                       |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Fix or polish one control, string, or spacing   | Observe it in its real context, critique, fix. No variants.                                          |
| Refine a surface                                | Observe the full window and its transitions, name the problems, one or two candidates if unresolved. |
| Explore a direction or redesign core experience | The full loop: research, several substantially different hypotheses, lab experiment, user choice.    |
| Diagnose or review only                         | Observe and report. No production edits.                                                             |

Classify the surface before choosing ambition:

- **Operate** (lists, workbench, settings, Git): earned familiarity, precision,
  density where it helps scanning, near-instant response. Boldness shows as
  exactness.
- **Read** (conversation, documents, rich content): rhythm, measure, stillness,
  stable reading position. Nothing moves the text the reader is reading.
- **Identity moments** (first meeting a Bot, empty states, onboarding): room for
  illustration, expressive type, one authored motion.

Frequency sets the motion budget: the more often something happens, the less it
animates. Something used a hundred times a day animates barely or not at all.

An exploration request authorizes lab prototypes, not production rewrites.
Implementation of a chosen direction authorizes production changes in scope.

## The design loop

These are moves, not a ritual. Skip what the task does not need; repeat what it
does.

### Observe

- Look at the real thing: the running app through
  [test-exodus-app](../test-exodus-app/SKILL.md), or the specimen and lab
  routes. Check the whole window at shipping sizes and in light and dark themes,
  with real content: long mixed Chinese and English, real Bot and Room
  identities, running, failed, and unknown states.
- Use it, don't only look at it: type, send, stream, scroll back, resize, open
  and close mid-flight, switch targets, use the keyboard and an IME. Picture the
  fiftieth use of the day.
- Write each problem as a moment: trigger, expected, observed, which principle
  it breaks, and which mechanism you suspect. "My eye lost its line when the tool
  card expanded" is useful. "Feels cluttered" is not yet useful.
- Look at several levels: where the eye lands (blur the screenshot), what the
  user needs now, how many steps and how much travel the common action takes,
  how the surface changes over time, and whether it belongs in the study room.

### Research

- Look for how others solved the same problem, not for the same look. Start
  with [craft-cases](references/craft-cases.md), then search for primary
  sources: designers' write-ups, talks, specifications, source code. Look across
  fields too: book and editorial typography, cartography, film editing,
  architecture, instruments, games.
- Record the source, the mechanism, why it works there, and what differs in
  Exodus. Keep shipped implementations, experimental technology, and concept
  demos apart.
- Check a technique's maturity and cost in
  [techniques](references/techniques.md) before building on it.

### Diverge

- Unless you are exploring identity itself, write one sentence that pins the
  identity you are keeping (from DESIGN.md §1 and §4). Variation happens inside
  it.
- Generate hypotheses that differ on a named axis: information architecture,
  spatial model, disclosure depth, density, interaction model, motion language,
  material and light, typographic voice. Variants that differ only in color or
  copy count as one direction.
- Derive designs from primitives instead of picking from the component
  library: state the problem, choose the primitives that address it, and explain
  how they combine. The references give recipes, not prescriptions.
- Question the current design (§5) wherever it causes the observed problem. Ask
  whether this needs to be a card, panel, menu, or modal at all.
- Run the specificity test: would you produce this for any similar app? If so,
  push toward choices that come from Exodus's identity, content, and users.
- Be bold where it serves the user and restrained everywhere else. Spend
  expressive boldness in one place.

### Experiment

- Build high-fidelity, interactive prototypes in `/_gallery/lab`, or whole-page
  fixtures in the specimen. Give every variant the same content, timing, and
  viewport. Use real primitives where they exist; sketch new ones freely inside
  the lab.
- A prototype may depart from §4 and §5 to test a hypothesis; say so. It may
  re-present a §3 contract but never violate it.
- Exercise sequences, not stills: streaming, scrolling back, resizing, opening
  and reversing mid-flight, rapid repeats, reduced motion. Use the lab clock to
  reproduce exact moments.
- Lab code adds no production dependency and is deleted or retired once the
  question is answered ([lab](references/lab.md)).

### Critique

- Judge the rendered result before reading lint or detector output, so
  mechanical findings do not anchor the design judgment.
- Apply the [critique](references/critique.md) lenses. Compare variants at full
  size by instant toggling; slow motion down and scrub it; check dark theme,
  narrow width, both languages, and reduced motion.
- Name the mechanism and the measured value behind each judgment ("the panel
  eases in over 260 ms on an action used dozens of times a day").
- Remove one element and see whether anything was lost. Say what got worse, not
  only what got better.
- Keep observation, taste, and hypothesis separate. Report what you could not
  verify as `NOT_VERIFIED`.

### Converge

- Choose by the user benefit you can show. When directions differ materially,
  present them with their tradeoffs and a recommendation; the user decides. Do
  not merge every option's distinctive feature.
- Carry the chosen language through every affected state and surface. Change
  tokens and primitives, with their consumers, instead of overriding locally.
- Delete superseded candidates and settled lab experiments.
- Keep what you learned in the right place: a confirmed, reusable judgment is
  proposed for DESIGN.md §4; a mechanical rule becomes a lint, token, or test
  when possible (a check beats a sentence); the new intent replaces §5; an
  untested idea goes to §6.

## Production boundary

- DESIGN.md §3 contracts hold everywhere. Concrete values come only from
  `ui/tokens.css`, `ui/motion/motionTokens.ts`, and `apps/web/src/ui/`
  primitives; extend them for real consumers instead of restyling with ad-hoc
  classes (lint enforces much of this).
- A technique enters production only with lab evidence of a clear experience
  benefit, a plain fallback for unsupported browsers and for reduced motion or
  transparency, a measured cost on the real flow, and no second engine for
  something the stack already does. New dependencies need explicit approval.
- Follow the repository gates in [AGENTS.md](../../../AGENTS.md) and use
  frontend-engineering for ownership, lifecycle, and performance. Keyboard,
  focus, IME, contrast, translation, and reduced motion are part of the design,
  not a later pass.
- Never rework production surfaces under an exploration or review request.

## Learn from feedback

- Taste comes from corrections. Watch for explicit corrections, silent edits to
  your output, repeated nudges (record where they ended up), choices between
  variants, and confirmed non-obvious decisions.
- Generalize to the class of surface, with the user's reason or an explicitly
  inferred one. If an existing rule should have prevented the miss, sharpen it
  instead of adding another. A local preference stays local.
- Record task decisions in the existing plan. Propose additions to DESIGN.md §4
  and write them only after the user confirms.

## Report

State the problem as observed moments, the axes explored, the evidence (lab URL
with `?t=` for a reproducible frame, screenshots, traces, frame reports), the
decision and its benefit, what was removed, what remains `NOT_VERIFIED`, and
which choices are left to the user. Do not present an unrendered design or a lab
candidate as an approved, finished one.
