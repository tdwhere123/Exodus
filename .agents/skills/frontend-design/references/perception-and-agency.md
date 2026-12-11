# Perception and agency

How people see, attend, and trust, and how that shapes the presentation of
persistent Bots, Rooms, and background Workers. Format and tags as in
[space-and-type](space-and-type.md). Product semantics come from the specs and
DESIGN.md §3; this file explains how to present them well.

## Perception and cognition

### Gestalt grouping

- Proximity, similarity, continuity, closure, figure and ground, common fate,
  common region, uniform connectedness [R: Wertheimer; Palmer 1992; Palmer and
  Rock 1994]. Proximity and connectedness usually beat similarity.
- **Use:** group by space first, a subtle region tint second, lines last. Items
  belonging to one Worker move and change together.
- **Judge:** a label equidistant between two fields; borders doing work spacing
  could do.

### Pre-attentive features

- Hue, luminance, size, orientation, motion, and enclosure are detected in
  parallel within about 200 ms; conjunctions (red and round) are not
  [R: Treisman and Gelade 1980; Healey].
- **Rule:** one feature, one meaning, and about one primary plus one secondary
  pop-out per screen. Exodus reserves the warm accent signal for what waits on
  the user.
- **Judge:** several elements popping at once; status encoded as a conjunction.

### Cognitive load

- Working memory holds about four chunks [R: Cowan 2001; Sweller 1988].
- **Use:** recognition over recall (faces, names, recent items); chunk agent
  output (summary first, detail on demand); keep state visible instead of
  remembered; at most about four options per decision.
- **Judge:** the user must remember which Worker did what; a modal flow hides
  the context needed to decide.

### Perceived latency

- About 100 ms feels instant, about 1 s keeps flow, about 10 s is the limit of
  attention [R: Miller 1968; Card, Robertson, and Mackinlay 1991; Nielsen].
  Under about 400 ms sustains productivity [R: Doherty and Thadani 1982].
- **Practice:** acknowledge input within 100 ms (the user's own message can echo
  locally at once). Delay spinners by roughly 300 ms and keep them at least about
  500 ms once shown. For 1 to 10 s, name the activity. Beyond 10 s, show steps or
  elapsed time, a cancel, and let the user leave.
- **Exodus:** time to first token deserves a calm, named acknowledgement, not
  silence and not a spinner flash.

### Object constancy

- People track objects across change; animated transitions and stable positions
  preserve identity [R: Robertson, Card, and Mackinlay 1993; Heer and Robertson
  2007].
- **Use:** the same Bot keeps the same face and position everywhere; lists do not
  reorder under the cursor; the line being read never moves while text streams
  below it.

### Change blindness and attention capture

- Large changes go unnoticed during a disruption such as a scroll or view switch
  [R: Rensink, O'Regan, and Clark 1997]. Abrupt onsets and motion capture
  attention involuntarily [R: Yantis and Jonides 1984].
- **Use:** background results that land while the user is elsewhere leave a
  trace: a brief one-time highlight on return or a digest entry. Reserve onset
  and motion for events the user would want to be interrupted by. Looping
  indicators in the periphery tax attention continuously; settle to a static
  glyph after a few seconds.
- **Judge:** ten Workers, ten spinners; an important completion silently
  swapping text.

## Human and agent

### Calm periphery

- Information moves between the center and the periphery of attention; calm
  technology informs without demanding focus [R/essay: Weiser and Brown 1995;
  P: Case, _Calm Technology_].
- **Escalation ladder (periphery → center):** static glyph → neutral count →
  in-place highlight → inline request in the timeline → modal only for blocking
  decisions with a deadline. Exodus's attention contract (DESIGN.md §3) already
  forbids counts and red dots for activity and background completion.
- Illustrated neighbors can carry ambient state, as long as a textual state
  exists for accessibility.

### Interruption

- Coordinate interruptions: immediate, negotiated (announce; the user chooses
  when), mediated, or scheduled [R: McFarlane 2002]. Deferring to task
  breakpoints reduces resumption cost [R: Iqbal and Bailey 2005, 2008].
- **Exodus:** batch background results for natural breaks (after sending, on
  returning to Main, on idle); only "waits on the user" may escalate; quiet
  hours queue rather than drop.

### Mixed initiative

- Act, ask, suggest, or stay silent based on the value of help versus the cost of
  interruption; when uncertain, do less, correctly; offer direct manipulation as
  an alternative; let the user invoke and dismiss efficiently [R: Horvitz 1999].
- Microsoft's guidelines for human-AI interaction add: make clear what the
  system can do and how well; scope services when in doubt; make clear why the
  system acted; convey consequences; notify about changes [R: Amershi et al.
  2019].

### Levels of automation

- Automation applies separately to acquiring information, analyzing it, choosing
  an action, and executing it, each at its own level [R: Parasuraman, Sheridan,
  and Wickens 2000].
- **Exodus:** set proactivity per action class. Reading and summarizing can be
  highly automatic; external effects, persona writes, and messaging others stay
  approve-first or come with a veto window. Show the level where it matters.

### Calibrated trust

- The goal is appropriate reliance, not maximal trust: show purpose, process,
  and performance per capability [R: Lee and See 2004]. Natural-language
  uncertainty reduces over-reliance; fake-precise confidence percentages do not
  help [R: Kim et al. 2024].
- **Use:** remembered facts and claims carry a named source (a `SourceRef` chip
  that opens on hover); unverified claims look different from verified ones.
- **Judge:** a uniformly confident tone; approvals rubber-stamped out of habit.

### Honest agent state

- Keep states distinct: queued, running, waiting on the user, blocked, succeeded,
  failed, cancelled, and unknown (contact lost; may or may not have run). Each
  state gets one glyph and one word, plus tabular elapsed time while active.
  Unknown is never drawn as failed or as success. Streaming tool arguments are
  not effects.
- **Progress:** determinate when steps are known; otherwise a live activity line
  naming the current step in plain words, with the trace one disclosure away.

### Undo and control

- Prefer undo to confirmation for reversible actions [P: Raskin]. Stop is always
  visible while something runs. Approvals show the exact effect (what, where,
  how reversible) and allow edit-then-approve. Irreversible external effects are
  approved before execution, and the interface says they cannot be undone.
- **Judge:** a cancel that hides the UI while work continues; an undo toast gone
  before it can be read.

## Combinations

| Situation                                   | Primitive stack                                                                                                         |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| A Worker finishes while the user reads Main | Calm periphery + breakpoint deferral + static glyph, no motion + one-time highlight when they return                    |
| A Bot asks for permission                   | Inline negotiated request + exact payload + Approve and Deny apart (Fitts) + accent reserved for "needs you" + keyboard |
| A Bot cites memory                          | Named source chip + peek on hover + verified/unverified distinction                                                     |
| Several Bots answering in a Room            | Stable faces and order + per-recipient state + no competing motion + one active speaker emphasized                      |
| A long-running task                         | Named current step + elapsed time + stop always visible + leave and get a quiet result later                            |
