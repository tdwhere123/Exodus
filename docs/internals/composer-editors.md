# Composer coordinates and serialization

The current web and desktop composer is implemented by
[ExodusComposer](../../apps/web/src/domains/interaction/composer/ExodusComposer.tsx)
and [ExodusComposerView](../../apps/web/src/domains/interaction/composer/ExodusComposerView.tsx).
The composer owns editing state; the send boundary assembles context in
[composerEnvelope.ts](../../apps/web/src/domains/interaction/composer/composerEnvelope.ts).
See [composer context references](composer-context-references.md) for the contract
between prompt text, chips and attachment metadata. Earlier Tiptap/ProseMirror
coordinates and list-continuation modules are not current implementation entry points.
