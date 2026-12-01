// Load only through an isolated Exodus development server's workflow loader.
// T3, Effect and Schema are injected by that loader; this is not a standalone Node script.
const { workflow, step } = T3;

const NoteInput = Schema.Struct({ text: Schema.String });
const NoteResult = Schema.Struct({ normalized: Schema.String });

workflow(
  "normalize-note",
  { version: 1, payload: NoteInput, returns: NoteResult },
  Effect.fn(function* (payload) {
    return yield* step(
      "normalize",
      { returns: NoteResult },
      Effect.sync(() => ({ normalized: payload.text.trim() })),
    );
  }),
);
