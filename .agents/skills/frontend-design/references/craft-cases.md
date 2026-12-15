# Craft cases

How strong products and designers solve problems Exodus shares. Borrow the
reasoning, not the palette or a control whose behavior belongs to a different
product model. Reading an article is not hands-on evaluation; say which you
did. Links marked (≈) are best-known locations to recheck before citing.

## How to borrow

1. Name the Exodus moment that has the problem (trigger, expected, observed).
2. Find a product or person who solved the same need, even in another field.
3. Write down the mechanism, why it works there, and what differs here
   (persistent Bots, Workers, permissions, deliveries, a study-room identity).
4. Compare on identical content in the isolated app. Use a fixture if replay helps.
   Keep it only if the comparison shows a benefit.

## Component decisions

External documentation only. Check the [Exodus consumer map](../../frontend-engineering/references/engineering-cases.md#shared-controls)
before proposing abstractions. These examples require no new dependencies.

| Trigger                                      | Mechanism and limit                                                                                                                                                                                         | Exercise                                                                            |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Filtering changes the model prematurely      | [Base UI Combobox](https://base-ui.com/react/components/combobox) separates input text and selected value. Keep highlights local and submit only an explicit choice.                                        | Compose Chinese, filter to zero, Escape, reopen and commit once.                    |
| Scrolling fires an action                    | [React Aria usePress](https://react-spectrum.adobe.com/react-aria/usePress.html) normalizes input and cancels on scroll. Compare native and Base UI behavior before adding handlers.                        | Press, drag away, scroll, then activate with Space and Enter. Count commands.       |
| Overflow strands keyboard users              | [Radix Dropdown Menu](https://www.radix-ui.com/primitives/docs/components/dropdown-menu) supports typeahead and keyboard navigation. Use existing Base UI menus for actions. Keep editable search separate. | Traverse disabled items, dismiss the top layer and verify focus after resize.       |
| Replies interrupt reading                    | [assistant-ui Thread](https://www.assistant-ui.com/docs/primitives/thread) pauses follow on user scroll and offers explicit return. Keep Exodus viewport ownership and avoid importing run-start jumps.     | Read older lines through selection, streaming and a new run, then return to latest. |
| Collapsed tools look successful during input | [AI Elements Tool](https://elements.ai-sdk.dev/components/tool) separates header, input and output. Adapt disclosure only. Exodus receipts govern finality.                                                 | Compare partial arguments, denial, error and result with details closed and open.   |

## Products

Treat transfers below as hypotheses unless verified in the current app.

### Apple: fluid interfaces and concentric materials

- **Mechanisms:** one-to-one tracking from the first touch; every animation
  interruptible from its current position and velocity; release velocity
  handed to the animation; snap targets chosen from the projected resting point;
  rubber-banding at edges; springs described by damping and response
  ([WWDC18 Designing Fluid Interfaces](https://developer.apple.com/videos/play/wwdc2018/803/)).
  Liquid Glass keeps glass on a floating control layer above solid content,
  uses a scroll-edge effect, and derives inner radii from outer ones
  ([WWDC25 Meet Liquid Glass](https://developer.apple.com/videos/play/wwdc2025/219/) (≈);
  [HIG](https://developer.apple.com/design/human-interface-guidelines/)).
- **Exodus transfer:** the floating composer is the control layer; the timeline
  is paper beneath it; resizable splits snap by projection; nested radii share a
  center. Test scroll-edge occlusion with long text. Leave lensing and gloss out.

### Linear: calm density and perceptual color

- **Mechanisms:** themes generated in a perceptual color space from base,
  accent, and contrast instead of dozens of hand-set variables; a dimmed sidebar
  and fewer separators ("don't compete for attention you haven't earned");
  local-first writes so the network is never on the interaction path; judging
  changes in the real app across complete views
  ([redesign](https://linear.app/now/how-we-redesigned-the-linear-ui) (≈),
  [design refresh](https://linear.app/now/behind-the-latest-design-refresh) (≈)).
- **Exodus transfer:** chrome a few notches dimmer than the conversation;
  theme generation as an open hypothesis; send, delivery, and turn shown as
  distinct states.

### Things: placement and capture

- **Mechanisms:** drag the add button to where the new item should be born
  (creation and placement in one gesture); a global quick-entry window that
  autofills the current context; items open in place while the list parts
  around them ([Things support](https://culturedcode.com/things/support/) (≈)).
- **Exodus transfer:** test expanding tool details in place. For capture,
  preview the destination and keep references in the current draft. Verify
  that browsing neither changes target nor sends anything.
- **Boundary:** a task list's completion model does not describe Bots,
  Workers, permissions, or deliveries.

### Raycast: intent over navigation

- **Mechanisms:** Enter runs the primary action; ⌘K opens an action panel of
  contextual secondary actions, each showing its shortcut, so the menu teaches
  how to skip it; no open or close animation on a hundred-times-a-day surface
  ([manual](https://manual.raycast.com) (≈)).
- **Exodus transfer:** action panels on messages, tool cards, and Bots with
  visible shortcuts; instant command palette.
- **Boundary:** a launcher disappears after each action; a persistent
  conversation workspace must not.

### Arc: spaces, decay, and peeking

- **Mechanisms:** Spaces with their own identity; temporary items that archive
  themselves; Peek previews a link in an overlay without committing; a small
  floating window for one-off tasks ([arc.net](https://arc.net)).
- **Exodus transfer:** faint space climate for Main, Room, and Worker (open
  hypothesis); reviewed Worker results and temporary Forks that recede on their
  own; peek a `SourceRef` or file, promote it to the workbench with one action.

### Zed: performance as design, following the agent

- **Mechanisms:** a frame budget treated like a game's; following a
  collaborator or agent as it opens files and edits; a review buffer gathering
  changes across files with hunk-level accept and reject
  ([GPUI](https://zed.dev/blog/videogame) (≈),
  [agent panel](https://zed.dev/docs/ai/agent-panel)).
- **Exodus transfer:** never re-render the timeline per token; an opt-in
  "follow this Worker" view that never steals focus; review scaled to the blast
  radius of a change.

### Craft: documents that zoom

- **Mechanisms:** any block can become a page; sub-pages appear as cards with a
  preview; entering a page is a smooth zoom ([craft.do](https://www.craft.do)).
- **Exodus transfer:** promote a long reply to a workbench document; preview
  long rich content with an outline instead of a wall of text.

### Agent interfaces

- **Mechanisms:** deliverables in a side panel while the chat holds the
  conversation (Claude Artifacts, ChatGPT Canvas); targeted edits on a
  selection; live, collapsible steps and claim-bound source chips (Perplexity);
  visible plans, collapsible tool logs, diff review before writing, per-call
  rejection, stop mid-flight (coding agents).
- **Exodus transfer:** three fidelities of agent work (a one-line human summary,
  an expandable card, the raw payload in the workbench); partial arguments look
  provisional; memory claims cite a source chip; approvals state what, where,
  and how reversible; proactive items wait quietly in a queue.

### Streaming chat implementations

- Follow only when the reader is at the end; scrolling up pauses following, not
  the stream; detect intent from input events; give the last message bottom
  slack; restore position by message identity, not pixels
  ([use-stick-to-bottom](https://github.com/stackblitz-labs/use-stick-to-bottom)).
  Several products now anchor the sent message near the top and let the reply
  grow below. Exodus tests this in the lab (`streaming-reading`).

## People and process

- **Rauno Freiberg:** interactions that feel right are made of mechanisms you
  can take apart. Build the idea, notice where it falls apart in use, and keep
  going until you can name why ([Invisible Details of Interaction
  Design](https://rauno.me/craft/interaction-design),
  [Devouring Details](https://devouringdetails.com)). Covers spatial
  consistency, Fitts's law at screen edges, scroll landmarks, safe triangles,
  and the difference between trackpad and mouse.
- **Emil Kowalski:** frequency decides motion; every animation has a job; ease
  out, origin-aware, interruptible; subtract first; judge the fiftieth use, not
  the first ([animations.dev](https://animations.dev),
  [skills](https://github.com/emilkowalski/skills)). His `learn-taste` turns
  corrections into class-level rules with reasons and prefers a check over a
  sentence.
- **Impeccable (Paul Bakaus):** classify each surface's mode before deciding
  ambition; refinement preserves while redesign replaces; pin identity before
  generating variants; give each variant a different axis; run the design
  judgment before mechanical detectors; ask product questions, not taste
  questions ([impeccable](https://github.com/pbakaus/impeccable)).
- **Anthropic frontend-design:** ground choices in the subject; plan tokens and
  rough wireframes before code; ask whether you would produce the same thing
  for any similar brief; spend boldness in one place
  ([skill](https://github.com/anthropics/skills/tree/main/skills/frontend-design)).
  Its history shows that banning specific fonts only moves the default; a
  process check lasts longer than a ban list.
- **Karri Saarinen (Linear):** design is a search; keep early exploration loose;
  every feature carries a lasting cost ([essays](https://karrisaarinen.com) (≈)).
- **Dieter Rams:** as little design as possible; thorough down to the last
  detail ([ten principles](https://www.vitsoe.com/us/about/good-design)).
- **Kenya Hara:** emptiness is a vessel the user completes, not a lack
  (_Designing Design_; _White_). Empty states should invite, not explain.
- **Edward Tufte, Robert Bringhurst:** remove non-data ink before shrinking
  data; typographic measure and rhythm serve the reader.

## Signals of quality

| Signal                | Check                                                                               |
| --------------------- | ----------------------------------------------------------------------------------- |
| No dead input         | Every press, drag, or keystroke changes something within a frame                    |
| Interruptible         | Reversing a panel mid-flight continues from where it is                             |
| Frequency-appropriate | Palette, menus, switching, hover are instant; motion is saved for rare moments      |
| Origin-aware          | Popovers grow from their trigger; detail arrives from its card                      |
| Concentric            | Nested corners share a center                                                       |
| Chrome recedes        | Navigation dimmer than content; few separators; matte floating controls             |
| Scroll respect        | The reader is never yanked; a way back to the latest; position restored by identity |
| Honest states         | Provisional, confirmed, and unknown look different; unknown is not zero or done     |
| Named sources         | Claims show where they come from                                                    |
| Keyboard parity       | Primary action on Enter; actions show their shortcuts                               |
| Accessible fallbacks  | Reduced motion, reduced transparency, increased contrast all work                   |
| Performance           | No per-token list re-render; smooth while streaming with the workbench open         |
