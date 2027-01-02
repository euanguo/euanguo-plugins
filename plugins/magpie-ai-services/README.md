# Magpie AI Services

Lightweight server-only [BB](https://getbb.app) plugin that registers an OpenAI-compatible AI service (`magpie`) for **thread titles** and **commit messages**.

By default it targets a local [Magpie](http://127.0.0.1:3425) gateway (`http://127.0.0.1:3425/v1`) with `group/deepseek-v4.1-flash-free` and `reasoning_effort: "none"` so replies finish well under BB's 5-second text timeout. Because it uses BB's official `experimental_aiServices` plugin hook instead of patching the `.app` bundle, BB desktop upgrades never wipe it out.

## Install

```sh
bb plugin install git:https://github.com/euanguo/euanguo-plugins.git --plugin magpie-ai-services
```

Or install from a local checkout:

```sh
bb plugin install ./plugins/magpie-ai-services --yes
```

## Activate for Titles & Commit Messages

```sh
bb settings ai-services set thread-title magpie --plugin magpie-ai-services
bb settings ai-services set commit-message magpie --plugin magpie-ai-services
bb settings ai-services test thread-title
bb settings ai-services test commit-message
```

## Settings (`Settings -> Installed plugins -> Magpie AI Services`)

| Key | Default | Notes |
| --- | --- | --- |
| `baseUrl` | `http://127.0.0.1:3425/v1` | OpenAI-compatible base URL before `/chat/completions` (`http://` or `https://`, no embedded credentials). |
| `model` | `group/deepseek-v4.1-flash-free` | Fast, low-reasoning model ID recommended to stay under BB's 5s timeout. |
| `apiKey` | *(empty, secret)* | Optional Bearer key stored in a `0600` secret file; never logged or exposed in error messages. |
| `reasoningEffort` | `none` | `"none"`, `"low"`, or `"default"` (omits `reasoning_effort` when a gateway rejects it). |
| `maxTokens` | `512` | Integer between `16` and `4096`. |
| `temperature` | `0.2` | Number between `0` and `2`. |
| `statusTimeoutMs` | `1500` | Timeout in ms for `GET <baseUrl>/models` readiness checks (`300` to `10000`). |

## Development

```sh
npm install
npm run check   # tsc --noEmit && node --test --experimental-strip-types test/*.test.ts && bb plugin build .
```

Zero runtime dependencies (`dependencies: {}`). Requires Node.js 22.16+ and BB 0.51+.

## License

MIT
