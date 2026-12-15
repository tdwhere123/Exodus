# Motion and interaction

Primitives for change over time and for direct control. Format and tags as in
[space-and-type](space-and-type.md). Exodus durations, easings, and springs
live in `apps/web/src/ui/motion/motionTokens.ts` and the `--ex-duration-*`
tokens; use them instead of copying numbers from here.

## Decide whether to animate

Answer in order; stop at the first "no".

1. **Frequency.** Used a hundred times a day (keyboard shortcuts, the command
   palette, switching conversations, typing) → no animation. Tens of times →
   barely: a near-instant state change. Occasional (dialogs, panels) → purposeful
   motion. Rare or first-time (meeting a Bot, onboarding) → room for delight
   [P: Kowalski; Freiberg].
2. **Purpose.** Feedback (the system heard you), spatial continuity (where it
   came from and went), or explanation (what changed). Decoration is not a
   purpose in task surfaces.
3. **Easing and timing.** Only now choose the curve and duration.

## Motion primitives

### Springs

- **Model:** a damped oscillator. Use designer parameters: duration (or
  response) and bounce. With unit mass, `k = (2π / d)²` and
  `c = 4π (1 − bounce) / d` [P: Apple WWDC23 "Animate with springs";
  Grajeda, [effortless springs](https://www.kvin.me/posts/effortless-ui-spring-animations)].
- **Defaults:** no bounce (critically damped) for structural UI. Bounce of
  roughly 0.1 to 0.2 only when the gesture carried momentum (a flick, a drag
  release). Never bounce errors, destructive actions, or text.
- **Build:** `motion/react` springs when velocity or interruption matters; CSS
  `linear()` sampled springs for fire-and-forget transitions (fixed duration, and
  an interrupted CSS transition restarts with zero velocity).
- **Judge:** wobble everywhere; a long invisible settle tail that blocks
  interaction (gate interactivity on perceived duration, not rest).

### Momentum and projection

- **Problem:** on release, motion must start at the pointer's velocity or it
  feels caught. Choose the snap target from the projected resting point, not the
  release point [S/P: Apple WWDC18 "Designing Fluid Interfaces"].
- **Exodus:** resizable splits and the workbench edge snap to detents by
  projection; sheets dismiss by flick direction.
- **Build:** track pointer velocity over the last ~100 ms and pass it to the
  spring. CSS cannot do this.
- **Judge:** a flicked sheet slows then speeds up; snapping ignores direction.

### Rubber-banding

- **Problem:** at a boundary, input maps sub-linearly to movement and a spring
  returns the object. The edge is felt without a hard wall.
- **Use:** timeline top with no older history, panel width limits. Not for
  ordinary page scroll the browser already handles.

### Interruptibility

- **Problem:** users act faster than animations. A reversible transition should reverse or
  retarget from its current presented value and velocity [S: WWDC18].
- **Build:** CSS transitions retarget; keyframe animations restart; JS springs
  retarget naturally. Prefer persistent elements with animated layout over
  mount/unmount when reversal matters. Never disable pointer events during a
  transition.
- **Judge:** clicks during an opening animation are swallowed or queued; the
  element jumps to its end state before reversing.

### Easing semantics

- Entering: decelerate (ease-out). Moving on screen: ease-in-out. Hover and
  color: gentle ease. Continuous mechanical motion: linear. Avoid ease-in on
  entering UI: it delays the moment the user is watching [P/S: Material;
  Kowalski].
- Exits are faster than entrances, roughly two-thirds to four-fifths.

### Duration

- Micro feedback about 100 to 150 ms; small components 150 to 250 ms; panels
  and sheets 250 to 400 ms. Duration grows sub-linearly with distance and size.
  Desktop runs shorter than mobile.
- Anything triggered more than about twenty times a day should not take more
  than about 200 ms.

### Choreography

- **Problem:** direct attention in sequence and express causality.
- **Rules:** cast roles first (lead, support, decoration, static). If two
  elements both want to lead, the hierarchy is wrong and motion cannot fix it.
  One entrance per container; stagger only the first few items, 30 to 80 ms
  apart and non-uniform, all done within about 300 ms; exits happen together.
  Good choreography mostly removes moving parts [P: Kowalski].
- **Exodus:** no stagger in timelines or lists that update often.

### Shared-element continuity

- **Problem:** object constancy across views: the card becomes the detail
  [R: Chang and Ungar 1993; Heer and Robertson 2007].
- **Build:** `motion/react` `layoutId` for interruptible in-panel morphs; native
  View Transitions for structural swaps. Morph containers and cross-fade text
  rather than stretching it. Virtualized lists make pairs unreliable.
- **Exodus:** a tool card's diff opens from the card into the workbench; closing
  returns focus to the card. A completed interaction card folds in place.

### Origin awareness

- Popovers scale from their trigger (Base UI exposes `--transform-origin`),
  from about 0.95 with opacity, never from 0. Dialogs stay centered. Panels
  arrive from the edge they belong to.

### Reduced motion

- Replace movement (translate, scale, zoom, parallax) with short opacity changes
  or instant end states; keep state feedback; stop looping ambient motion
  [S: WCAG 2.3.3, 2.2.2]. Reduced motion is gentler, not absent feedback.

[Motion's reduced motion policy](https://motion.dev/docs/react-accessibility)
can leave opacity active. Test OS and in-app reduction independently, including
CSS loops and delayed cleanup. Reverse mid-open, then reopen with the keyboard.
Check the latest intent wins, focus returns appropriately and no command waits
for animation completion.

## Interaction primitives

### Direct manipulation

- Continuous representation, physical actions instead of syntax, rapid,
  incremental, reversible operations with visible results [R: Shneiderman 1983].
- **Exodus:** drag a file into the composer, drag to reorder or resize, move a
  resource between panes. Every drag has a live preview and a
  keyboard equivalent [S: WCAG 2.5.7].

### Respond on the first pixel

- Track input one-to-one immediately and decide intent from projected velocity.
  Preserve selection and click thresholds before committing to a drag [S/P: WWDC18; Freiberg].

### Magnetism and snapping

- Reduce precision demands and show valid targets. Capture radius a few pixels,
  release radius larger (hysteresis); show a guide when snapping; offer a
  modifier to disable it.
- **Judge:** an item cannot be placed near a snap point; snapping fights fine
  adjustment.

### Icon optics

When equal boxes look uneven, compare silhouette, stroke, cap, negative space
and baseline next to Chinese text. [IBM's grid](https://www.ibm.com/design/language/iconography/ui-icons/design/)
illustrates angled strokes and padding. Start with the existing
[12/14/16 roles](../../../../apps/web/src/ui/icons.tsx), preserve provider marks
and adjust the glyph inside a stable target only if needed. Check actual size
and zoom, adjacent clicks, focus ring and accessible name.

### Fitts's law

- `MT = a + b·log₂(D/W + 1)` [R: Fitts 1954; MacKenzie 1992]. Screen edges and
  corners act as infinitely deep targets; menus at the cursor have near-zero
  distance. Aim for 24 × 24 CSS px or larger pointer targets.
  [WCAG 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) includes exceptions.
  For spacing, center a 24 CSS px diameter circle on each undersized bounding
  box and check against other targets and such circles. Prefer padding and
  avoid overlapping invisible hit areas.
- **Judge:** tiny icon buttons clustered; a destructive action next to a
  frequent one.

### Progressive disclosure

- Hide complexity until needed, at most about two levels deep, split by real
  frequency of use [R/P: NN/g].
- **Exodus:** tool calls as a one-line human summary → expandable steps → raw
  payload in the workbench. Errors and permission requests are never hidden.
- **Judge:** the same section expanded again and again (it belongs on top).

### Contextual actions

- The primary action is always visible; secondary actions appear on hover or
  focus and are always reachable from the keyboard and context menu. Show
  shortcuts in menus so the menu teaches how to skip it [P: Raycast].
- **Judge:** hover-only affordances; layout shift when actions appear.

### Hover intent and safe triangles

- Diagonal movement toward a submenu must not close it [P: Kamens on Amazon's
  mega dropdown]. Open hover cards after about 100 to 200 ms, close after about
  300 ms; once one tooltip is open, adjacent ones open instantly.

### Keyboard first

- A command palette, roving focus in lists, visible `:focus-visible`, Escape
  closes only the topmost layer, focus returns to the invoker [S: WAI-ARIA APG].
  Respect IME composition in every key handler.

### Optimistic and honest feedback

- Optimistic UI only for high-success, reversible, idempotent actions (rename,
  reorder, mark read), with visible rollback and a reason on failure.
- Never for effects with external consequences: sending to a model, running
  tools, spending money. There, show submitted or pending honestly; unknown
  never proves non-execution (DESIGN.md §3).

## Combinations

| Situation                               | Primitive stack                                                                                                   |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Open a diff from a tool card            | Shared-element continuity + semantic zoom + no-bounce spring + focus return on close                              |
| Resize the workbench                    | First-pixel tracking + projection to detents + rubber band at limits + instant under reduced motion               |
| Approval or question card completes     | Fold in place + height morph + receipt row + no celebration motion                                                |
| Send a message                          | Instant local echo of the user's own text + honest sending state + send ↔ stop morph + no motion on keyboard send |
| Command palette, conversation switching | No animation; instant response is the craft                                                                       |
