<div align="center">

<img src="public/icon.svg" width="72" alt="iLaTeX logo">

# iLaTeX

**A self-hosted LaTeX editor with an AI assistant that proposes edits you can review.**

Source and PDF side by side, compiled on your own machine. Ask the assistant to rewrite a paragraph,
fix compile errors or restructure a section; its changes come back as tracked proposals you accept
or reject paragraph by paragraph. Works with Claude, with local models (SGLang, vLLM, Ollama,
llama.cpp…), and with anything that speaks the Anthropic or OpenAI API.

[Features](#features) · [Quick start](#quick-start) · [Models](#choosing-a-model) · [Deploy](#deploying) · [Contributing](#contributing)

![iLaTeX: source, review bar, assistant and PDF](docs/screenshot.png)

</div>

---

## Features

**Writing**
- CodeMirror 6 editor with LaTeX highlighting, autocomplete for commands, environments, `\ref` labels and `\cite` keys, bracket matching, folding, search and replace, and shortcuts for bold, italics, comments and more.
- File tree with upload, download, rename, delete and folders; pictures and PDF figures open as previews; an outline of sections; any `.tex` file can be the main file.
- Autosave while you type, compile on save (or on demand), with **pdflatex**, **xelatex** or **lualatex** through `latexmk`.
- Errors and warnings parsed from the log, linked to the right line, shown inline in the editor.

**PDF**
- Fast pdf.js viewer with zoom, fit-width, dark mode and page navigation.
- **SyncTeX** both ways: double-click the PDF to jump to the source, or jump from the cursor to the PDF.
- Download the whole document or **any page range**, with previews of the first and last page.

**AI assistant**
- Ask in plain language, with the current selection attached as context (`Ctrl/⌘ K`).
- The assistant edits the project's files directly, and **every change becomes a proposal**: word-level diffs inline, accept or reject per paragraph, or all at once per file. Changes count as accepted until you reject them, so the PDF always shows the latest text.
- A dot in the file tree marks files with changes waiting for review; counters show how many are above and below.
- **Auto-fix**: when a save leaves compile errors, the assistant can try a quick fix. If the cause isn't obvious, it asks first.
- Live activity (reading, editing, thinking), streamed replies, permission prompts and questions answered inline.
- The assistant's to-do list as a checklist that updates as it works; its thinking as readable "Thought" steps; finished steps folded into one line ("Read 2 files, edited 1 file").
- Attach files or pictures to a request (paperclip, paste or drop). They are saved outside the project, and pictures are shown to the model.
- Messages sent while the assistant works wait above the box (**Send now** puts one into the running turn, `Ctrl/⌘ Enter` does that directly); `Esc` stops it.
- A suggested next request after each turn (`Tab` takes it), background commands and subagents with their output and a Stop button, and how full the conversation's context is.
- Edit a message you sent: the conversation goes back to before it so you can change and resend it (file changes stay; undo them with Reject or History).
- **Compact** replaces a long conversation with a short summary; **New** deletes it (after asking) and starts a fresh one.
- Pick the model and effort per request: Claude models, local models, or both.

**History**
- Snapshots before every assistant request, every 10 minutes while you edit, and on demand, thinned out over time.
- Word-level diffs against any snapshot; restore a single file or the whole project.

**Self-hosted and private**
- Your files never leave your machine, except what you send to the model you choose.
- Password login (scrypt), HTTP-only cookies, CSRF protection, a strict Content-Security-Policy, an IP allowlist, and no shell escape for TeX.
- Phone and tablet friendly: works as an installable web app.

## Quick start

**Requirements:** Node.js 20+, a TeX distribution with `latexmk` (TeX Live or MiKTeX), optionally `synctex`
and poppler (`pdfseparate`/`pdfunite`, for page-range downloads). For Claude, also install
[Claude Code](https://docs.claude.com/en/docs/claude-code/overview) and sign in once (`claude`).

```bash
git clone https://github.com/parag1604/ilatex.git
cd ilatex
npm install
npm run setup      # choose a login password
npm start          # → http://127.0.0.1:8766
```

Open the page, log in, and either **Open folder** (any folder with a `.tex` file containing
`\documentclass`) or **New project**.

On Debian/Ubuntu, the TeX side is:

```bash
sudo apt install texlive-latex-extra texlive-fonts-recommended latexmk poppler-utils
```

## Choosing a model

The assistant is [Claude Code](https://docs.claude.com/en/docs/claude-code/overview), run through the
[Claude Agent SDK](https://docs.claude.com/en/api/agent-sdk/overview). That gives it a solid agent loop
(reading, editing, searching, running TeX when needed) whatever model sits behind it. Models are set in
`~/.config/ilatex/config.json`.

### Claude (default)

Nothing to configure: iLaTeX uses your Claude Code login (a Claude subscription or an API key). The
model picker lists the models your account offers, and a small ring shows your plan's usage.

### Local models and other servers

Add entries to `endpoints`. Two kinds are supported:

| `api` | For servers that speak… | Examples |
|---|---|---|
| `"anthropic"` (default) | the Anthropic Messages API (`/v1/messages`) | SGLang, vLLM, Ollama, LiteLLM proxy |
| `"openai"` | the OpenAI Chat Completions API (`/v1/chat/completions`) | llama.cpp server, LM Studio, vLLM, SGLang, OpenRouter, most hosted APIs |

OpenAI-style servers are reached through a small translator built into iLaTeX. It runs on
`127.0.0.1` with a random token and converts messages, tool calls and streaming both ways.

```jsonc
{
  "endpoints": [
    {
      "id": "local",                       // letters, digits, - and _
      "name": "Workstation · Qwen",        // the group name in the model picker
      "api": "openai",
      "baseUrl": "http://127.0.0.1:30000/v1",
      "apiKey": "",                        // if the server needs one
      "models": ["qwen3.8"],
      "efforts": ["low", "medium", "xhigh"], // optional: reasoning-effort levels the server accepts
      "effort": "medium"                     // optional: the default level
    }
  ],
  "claude": true                           // false hides Claude models (no Claude Code login needed)
}
```

Restart iLaTeX after editing the config. The models then appear in the picker under the endpoint's name.

> [!IMPORTANT]
> The model must support **tool calling**: the assistant edits files through tools. Start the server
> with its tool-call parser enabled, and give it a long context (Claude Code's own instructions take
> about 20K tokens). 64K is a workable minimum; 128K or more is comfortable.

When an endpoint is in use, Claude Code runs with a separate, empty config folder
(`~/.config/ilatex/endpoint-claude`). Your Claude login is never sent to that server, and no background
requests go to Anthropic.

#### Example: SGLang

```bash
python -m sglang.launch_server --model-path Qwen/Qwen3-32B \
  --host 127.0.0.1 --port 30000 --served-model-name qwen3 \
  --context-length 131072 --reasoning-parser qwen3 --tool-call-parser qwen25
```

SGLang serves both APIs, so either `"api": "anthropic", "baseUrl": "http://127.0.0.1:30000"` or
`"api": "openai", "baseUrl": "http://127.0.0.1:30000/v1"` works. Check your model's card for the right
`--tool-call-parser`.

#### Example: vLLM

```bash
vllm serve Qwen/Qwen3-32B --port 8000 --max-model-len 131072 \
  --enable-auto-tool-choice --tool-call-parser hermes --served-model-name qwen3
```

Use `"api": "openai", "baseUrl": "http://127.0.0.1:8000/v1"`.

#### Example: Ollama

```bash
ollama pull qwen3:32b
OLLAMA_CONTEXT_LENGTH=65536 ollama serve
```

Use `"api": "anthropic", "baseUrl": "http://127.0.0.1:11434"`, or `"api": "openai"` with
`"baseUrl": "http://127.0.0.1:11434/v1"`.

#### Model on another machine

Keep the model server bound to `127.0.0.1` on that machine and forward a port over SSH:

```bash
ssh -N -L 127.0.0.1:30000:127.0.0.1:30000 user@gpu-box
```

#### Hosted APIs (OpenAI, Gemini, OpenRouter, …)

Any OpenAI-compatible API works with `"api": "openai"`, its base URL, your key in `apiKey`, and the
model names you want in `models`. Results vary with each model's tool-calling quality.

## Deploying

### Settings

`~/.config/ilatex/config.json` (or `$ILATEX_HOME/config.json`), written by `npm run setup`:

| Key | Default | Meaning |
|---|---|---|
| `port` | `8766` | Port to listen on |
| `host` | `127.0.0.1` | Address to listen on (`0.0.0.0` for your network) |
| `allowedCidrs` | loopback | Only these addresses can connect at all |
| `tls` | none | `{ "key": "...", "cert": "..." }` (paths relative to the config folder) to serve HTTPS |
| `claudePath` | the SDK's own | Path to a `claude` executable to use instead |
| `autoCompactWindow` | `400000` | Tokens at which a Claude conversation is compacted (at least 100000) |
| `claude` | `true` | `false` to hide Claude models |
| `endpoints` | `[]` | Other model servers ([above](#local-models-and-other-servers)) |
| `links` | `[]` | Extra links for the app menu: `[{ "label": "...", "url": "https://..." }]`; `{host}` in a URL becomes the host the page was opened on |

### On your network, with HTTPS

```bash
npm run setup -- --lan
```

This makes a small private certificate authority (name-constrained to private addresses, so it can't
vouch for public sites) and a certificate for this machine's addresses. It also listens on `0.0.0.0`
and allows your local subnet. Install `~/.config/ilatex/certs/ca.pem` on the devices you use, or put
iLaTeX behind your own reverse proxy (Caddy, nginx) instead.

> [!WARNING]
> The assistant can edit files and, with your approval, run commands in project folders. Expose iLaTeX
> only to networks you trust, use a strong password, and don't open it to the internet without a VPN
> or an authenticating proxy in front.

### As a service (systemd, user)

```ini
# ~/.config/systemd/user/ilatex.service
[Unit]
Description=iLaTeX
After=network-online.target

[Service]
WorkingDirectory=%h/ilatex
ExecStart=/usr/bin/node server.mjs
Restart=on-failure

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now ilatex
loginctl enable-linger "$USER"   # keep it running after you log out
```

### Data

Everything iLaTeX keeps is in the config folder: the project list, history snapshots, pending reviews,
conversations, logins and logs. Your documents stay where they are; iLaTeX opens folders in place.
Build output goes to `~/.cache/ilatex`.

## Using it

| | |
|---|---|
| `Ctrl/⌘ S` | Save (and compile, when **Auto** is on) |
| `Ctrl/⌘ Enter` | Compile now |
| `Ctrl/⌘ K` | Ask the assistant about the selection |
| Double-click the PDF | Jump to that line in the source |
| `Ctrl/⌘ /` | Comment or uncomment lines |

- **Ask**: type a request in the box at the bottom. Select text first to point at something specific.
- **Review**: after the assistant's turn, changed files get a dot. Open one to see each change inline, then use **Accept**/**Reject** per change or **Accept all**/**Reject all** for the file.
- **History**: the clock button lists snapshots; pick one to compare and restore.

## Contributing

Contributions are welcome, from typo fixes to new features. The code is small and has no build step:
plain ES modules in the browser and a single Node server.

```
server.mjs              HTTP server, auth, routes
lib/latex.mjs           projects, files, compiling, SyncTeX, history, reviews
lib/agent.mjs           the assistant (Claude Agent SDK), model endpoints
lib/openai-bridge.mjs   Anthropic ⇄ OpenAI API translator
lib/auth.mjs            password login, sessions, IP allowlist
public/latex.js         the editor page (CodeMirror, pdf.js, review, history)
public/ui.js            shared UI helpers, model pickers, word diffs
test/                   node:test unit and server tests
```

1. Fork the repository and create a branch: `git checkout -b my-change`.
2. Run it locally with a separate data folder: `ILATEX_HOME=/tmp/ilatex-dev npm run setup && ILATEX_HOME=/tmp/ilatex-dev npm start`.
3. Make your change, add or update tests, and run `npm test`.
4. Open a pull request describing what changed and why, with a screenshot for UI changes.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the details and code style. Bugs and ideas go in
[issues](https://github.com/parag1604/ilatex/issues). Security reports go through [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). iLaTeX installs third-party packages under their own licenses, including CodeMirror
(MIT), pdf.js (Apache-2.0), KaTeX (MIT), marked (MIT) and DOMPurify (Apache-2.0/MPL-2.0). The Claude
Agent SDK and Claude Code are covered by Anthropic's terms; they are installed from npm, not included here.
iLaTeX is an independent project and is not affiliated with Anthropic or any model provider.
