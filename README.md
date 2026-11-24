<p align="center">
  <img
    src="./assets/prod/t3-black-web-icon-192x192.png"
    width="80"
    height="80"
    alt="Exodus"
  />
</p>

<h1 align="center">Exodus</h1>

<p align="center">
  A single-user, local-first personal agent and collaborative environment.
</p>

Exodus is a pre-release snapshot fork of T3 Code. Upstream is not tracked. One
human keeps long-term relationships with a small set of persistent Bots across a
continuous direct timeline (`Main`), multi-Bot chat rooms (`Room`), background
`Worker`s, and same-identity `Fork`s. Coding is a first-class capability on
demand. Pi is the sole agent runtime.

- [Docs](./docs/README.md)
- [Agent instructions](./AGENTS.md)
- [Handbook](./docs/handbook/README.md)
- [Contributing](./CONTRIBUTING.md)

## Local development

From the repository root:

```sh
vp i
vp run typecheck
pnpm check:changed
```

`vp i` installs workspace dependencies. `vp run typecheck` typechecks packages.
`pnpm check:changed` is the fast changed-file gate while iterating on a slice.
Full serial gates live in the [handbook](./docs/handbook/README.md).

## License

[MIT](./LICENSE)
