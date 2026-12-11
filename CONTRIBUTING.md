# Contributing to iLaTeX

Thanks for helping. Every pull request is reviewed by a person, so small, focused changes get merged fastest.

## Setting up

```bash
git clone https://github.com/<you>/ilatex.git
cd ilatex
npm install
export ILATEX_HOME=/tmp/ilatex-dev   # keep development data apart from your real projects
npm run setup
npm start                             # http://127.0.0.1:8766
```

You need Node.js 20+ and `latexmk` to compile documents. For the assistant, either sign in to Claude
Code (`claude`) or add a local model under `endpoints` (see the README). The tests need neither.

## Making a change

1. Open an issue first for anything bigger than a bug fix, so we can agree on the approach.
2. Create a branch from `main`.
3. Keep the change focused: one fix or feature per pull request.
4. Add or update tests in `test/` and run `npm test`.
5. Try it in a browser, on a narrow (phone-sized) window too if you touched the UI.
6. Open a pull request: what changed, why, how you tested it, and a screenshot for UI changes.

CI runs the tests on Node 20 and 22, plus a real LaTeX compile.

## Code style

- No build step and no framework: plain ES modules in `public/`, plain Node in `server.mjs` and `lib/`.
  New runtime dependencies need a good reason.
- Two-space indentation, double quotes, semicolons. Match the code around you.
- Comments explain *why*, in plain sentences.
- User-visible text is short, plain and specific ("Compiled · 0.4 s", not "Operation completed successfully").
- Never put untrusted text into `innerHTML`: use `textContent` (the `h()` helper does), and send model
  output only through `renderMarkdown`, which sanitizes it.
- Anything that touches paths must stay inside the project folder (`resolveIn`). TeX runs without shell escape.

## Where things are

| | |
|---|---|
| `server.mjs` | HTTP(S) server, login, routes |
| `lib/latex.mjs` | projects, files, compile, SyncTeX, history, reviews |
| `lib/agent.mjs` | the assistant: Claude Agent SDK, model endpoints, event stream |
| `lib/openai-bridge.mjs` | Anthropic ⇄ OpenAI Chat Completions translator |
| `public/latex.js` | the editor page |
| `public/ui.js` | DOM helper, API calls, model/effort pickers, word diffs |
| `public/style.css` | all styles; colors come from the tokens at the top |

## Reporting bugs

Open an issue with what you did, what you expected, what happened, your browser and OS, and the
relevant lines from `ilatex.log` in your config folder. Remove anything private from them first.
Security problems go through [SECURITY.md](SECURITY.md), not public issues.

By contributing you agree that your contributions are licensed under the MIT License.
