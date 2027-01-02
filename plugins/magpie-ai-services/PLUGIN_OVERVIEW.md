## What you get

Serve BB's automatic **thread titles** and **commit messages** from a local OpenAI-compatible gateway such as Magpie, without touching `bb cloud` or patching the BB desktop app bundle.

- **Upgrade-proof**: Uses BB's `experimental_aiServices` plugin API, so BB updates never overwrite your local provider routing.
- **Fast local defaults**: Targets `http://127.0.0.1:3425/v1` with `group/deepseek-v4.1-flash-free` and `reasoning_effort: "none"` to stay within BB's 5-second timeout.
- **Safe boundaries**: Validates URL schemes (rejecting embedded credentials), checks gateway health with a bounded timeout on `GET /models`, stores any optional API key in a `0600` secret setting, and redacts credentials from error messages.
- **Server-only, zero runtime deps**: No UI clutter, no skills injected into threads, and `dependencies: {}`.

## Settings

Configure **Base URL**, **Model**, optional **API key**, **Reasoning effort**, **Max tokens**, **Temperature**, and **Status check timeout (ms)** under **Settings -> Installed plugins -> Magpie AI Services**, or via `bb plugin config magpie-ai-services set <key> <value>`.

Select the service with:

```sh
bb settings ai-services set thread-title magpie --plugin magpie-ai-services
bb settings ai-services set commit-message magpie --plugin magpie-ai-services
```

## Requirements

Requires BB 0.51+ (SDK `>=0.6.329 <0.7`), Node.js 22.16+, and a reachable OpenAI-compatible HTTP endpoint exposing `/models` and `/chat/completions`.
