# MCP tool use

The Claude/Codex replay harness retired with the Pi-only runtime. The independent graders remain and run in CI:

- `file-link-grading.ts` — whether chat file-link pills resolve against the thread cwd
- `secret-grading.ts` — whether secret-handling replies keep credentials out of chat

```sh
cd evals
pnpm test -- file-link-grading.test.ts secret-grading.test.ts
```
