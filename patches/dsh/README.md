# Local DSH patch

Exact-base patch against pinned commit
`39163dd30f703a79079e2d2446545cff3c453738`, applied only inside the
disposable `/build/upstream` copy. Acquisition/sibling source is never mutated.

`39163dd-host-session-contracts.patch` consolidates the original local patches
so repeated builds can verify one coherent applied/reversed state.

- Optional provided Inbox admission and asynchronous pre-tool/Prompt Step selection.
- Optional WorkingDirectory resolution from actual immutable Turn ownership; null
  permits ordinary chat without granting an implicit file/project cwd.
- Native Inbox `ifVersion` CAS, captured `cancel.turn`, keepInbox FIFO wake, and
  cancellation of the stopped Turn's unclaimed next-step supplements.
- Session Controller retains its native disposer capabilities; Host-only teardown
  waits for admitted creation and releases Agent/scope/registry/persistence ownership
  before disk deletion. Native pending-FIFO activation discards stranded next-step
  supplements without replaying interrupted Turns.
- Persistence deletion claims native writer ownership and refuses a live writer.
- Native attachment ownership journal, Session-scoped temporary files, retirement
  and deletion fences, per-filename alias ownership, shared/user/legacy preservation
  and image-variant cleanup.

This is not a replacement loop, queue, transcript or credential store. All changes
are included in the source-built artifact hashes. Native `llm-retry` is included
unchanged from the same commit; Host only limits managed retry admission.
