# Critique

Lenses and tests for judging a design. frontend-design uses them for
self-critique; frontend-review uses them for independent acceptance. Judge the
rendered result first and read lint or detector output afterwards, so mechanical
findings do not anchor the judgment.

## Before judging

- Render at shipping sizes with real content and real states, in relevant schemes
  and languages. Start in the isolated running app. Optional fixtures help
  reproduce a state. Exercise focus, IME, scrolling and motion directly.
- For variants: identical content, timing, viewport, zoom, and state. Compare at full
  size by instant toggling (lab digits `1` to `9`), not as thumbnails. Side by
  side suits motion and small components; reading comfort needs full width.
- Write the decision axis being judged (for example density, disclosure depth,
  scroll policy). Judge that axis; note other differences as confounds.

## Lenses

| Lens               | Questions                                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Specificity        | Could an unrelated product use this unchanged? What here could only belong to Exodus?                            |
| Composition        | Where does the eye land first (blur test)? Is there one focal point? Do groups survive a squint?                 |
| Hierarchy          | Is importance coded by more than one channel? Is weight doing the work borders are doing?                        |
| Typography         | Measure, leading, scale steps, CJK spacing and punctuation, numerals. Does the text read like a book or a form?  |
| Light and material | One light direction? Shadows only on floating things? Concentric radii? Is text contrast stable over material?   |
| Tactility          | Does every input answer within a frame? Is press, hover, and drag feedback proportionate to frequency?           |
| Continuity         | Where did this come from and where does it go? Can it be reversed mid-flight? Does the reading position hold?    |
| Cognitive load     | What must the user remember? How many options at this decision? Is the next step obvious?                        |
| Efficiency         | Steps and pointer travel for the common action; keyboard path; IME safety; the fiftieth use of the day.          |
| Honesty and agency | Are running, waiting, failed, and unknown distinct? Can the user stop, undo, or see the effect before approving? |
| Attention          | What pulls attention without earning it? Would this interruption survive a cost-benefit test?                    |
| Humanity           | Does the copy sound like a considerate person? Does the surface belong to the study room?                        |
| Robustness         | Long names and paths, empty and error states that can really occur, narrow width, dark theme, reduced motion.    |

## Quick tests

- **Blur:** 8 to 12 px Gaussian blur on a screenshot; the first blob is the focus.
- **Squint:** groups and hierarchy still read.
- **Remove one thing:** if nothing was lost, it stays removed.
- **Fiftieth use:** imagine it after fifty uses today. Anything you would skip
  is too slow or too loud.
- **Interrupt:** trigger, reverse halfway, trigger again quickly.
- **Slow motion and scrub:** 0.5× in the lab, or DevTools animation inspector;
  look for wobble, jumps, and pieces moving without a role.
- **Reduced motion and transparency:** emulate in DevTools Rendering; the state
  and action remain available.
- **Specificity:** describe the design in one sentence without naming Exodus;
  if it fits any AI product, push further.
- **Count signals:** at most one primary and one secondary pop-out per screen.

## Writing a finding

- State the moment, the evidence (lab URL with `?t=`, screenshot, trace, frame
  report), the principle or contract involved, the mechanism, and the impact.
- Separate observation ("the prompt scrolls off while the reply streams"), taste
  ("I prefer a quieter rail"), and hypothesis ("anchoring would keep the line
  steady"). Taste is never a blocking defect unless DESIGN.md §4 confirms it.
- Name what got worse as well as what got better.
- Mark anything unverified as `NOT_VERIFIED`, with the moment a person should
  check by hand.
