# AI models

Nexus Command uses one AI model for the app, the Copilot and the included n8n workflows. The easiest way to set or change it is `npm run setup`. This page explains the settings behind it.

## Choose a provider

| Provider | `LLM_PROVIDER` | `LLM_BASE_URL` |
| :--- | :--- | :--- |
| None (rule-based results only) | `gemini`, with an empty `GEMINI_API_KEY` | |
| Google Gemini | `gemini` | |
| Ollama on this computer | `openai_compatible` | `http://host.docker.internal:11434/v1` |
| LM Studio on this computer | `openai_compatible` | `http://host.docker.internal:1234/v1` |
| OpenAI | `openai_compatible` | `https://api.openai.com/v1` |
| Mistral | `openai_compatible` | `https://api.mistral.ai/v1` |
| OpenRouter | `openai_compatible` | `https://openrouter.ai/api/v1` |
| vLLM or another compatible server | `openai_compatible` | its address, ending in `/v1` |

`host.docker.internal` is how the backend, which runs in Docker, reaches a program on your computer. `localhost` would point to the container itself.

## Settings in `.env`

| Setting | Meaning |
| :--- | :--- |
| `LLM_MODEL` | Model name exactly as the server lists it |
| `LLM_API_KEY` | Key for the service. Leave it empty for local servers that need none |
| `LLM_FALLBACK_MODEL` | Optional second model, tried when the first one fails |
| `LLM_EMBEDDING_MODEL` | Optional model for document search |
| `LLM_TIMEOUT_SECONDS` | Raise it if a local model is slow |
| `RAG_EMBEDDING_PROVIDER` | `local` (built in, offline), `gemini` or `openai_compatible` |
| `GEMINI_API_KEY`, `GEMINI_DEFAULT_MODEL` | Used when the provider is `gemini` |
| `GEMINI_MAX_RPM`, `GEMINI_MAX_RPD` | Requests per minute and per day. They apply to every provider, so raise them for a local model |

Apply changes with `docker compose up -d`.

### Example with Ollama

Download a model with `ollama pull <model>`, then set:

```dotenv
LLM_PROVIDER=openai_compatible
LLM_BASE_URL=http://host.docker.internal:11434/v1
LLM_MODEL=<model>
```

On Linux, Ollama must also listen outside `localhost` so that Docker can reach it (`OLLAMA_HOST=0.0.0.0`). Block that port in your firewall for other computers.

## Document search

The built-in `local` search needs no model. An embedding model can find related text that uses different words. After changing it, open **Setup & guide** and choose **Rebuild search index** for each company.

Vectors are stored with 256 dimensions. Larger ones are reduced to that size, which loses some precision.

## Models inside n8n

The included workflows contain no AI nodes. When they need AI they call the Nexus backend, so they use the model configured above and its privacy filter.

You can also add any n8n AI node, with your own credentials, to workflows you create or copy. Those nodes contact their provider directly: Nexus does not replace personal data, apply its limits or record those calls.

## What to expect

- Small local models can fail at structured tasks such as drafting a process. Nexus then keeps its rule-based result.
- The Gemini and OpenAI-compatible connections are covered by automated tests. The second one was also tested end to end against a simulated server. Individual services and models have not all been tried, so please [open an issue](https://github.com/ASRtech-dev/nexus-command/issues) if one does not work.
- With `PRIVACY_MODE=local_only`, every AI call is blocked, including calls to a local model.
