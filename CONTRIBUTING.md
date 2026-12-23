# Contributing

Issues and pull requests are welcome in English or Spanish. For a large change, open an issue first so we can agree on the approach.

## Set up

Run `npm run setup`, then `npm start`. To keep a development copy apart from the one you use, give it its own folder and set another `NEXUS_STACK` name and other ports; the wizard offers this when it finds a conflict.

## Check your change

```bash
npm run check          # types, lint and frontend tests
npm run build
docker compose exec -T backend ruff check app tests
docker compose exec -T backend pytest -q
npm run test:e2e       # needs the full stack and the demo data
```

If you change the API, run `npm run gen:api` with the backend running.

## Rules that protect users

1. All AI calls go through `backend/app/infrastructure/llm/gemini_client.py`, which pseudonymizes, checks, limits and records them. Add providers as a transport behind it.
2. Money, scores, risk ratings and Go/No-Go results are calculated in code, never by a model.
3. Workflows in `infra/n8n/workflows/` ship inactive, contain no AI nodes and no keys, and verify the signature of incoming webhooks.
4. AI output stays a draft until a person approves it.
5. Sealed reports and the audit trail are append-only.
6. The privacy filter is described as reversible pseudonymization. Do not promise anonymity or GDPR compliance.
7. Never commit `.env`, keys or real personal data. Use fictional samples and `.example` addresses.

Contributions are accepted under the [Apache License 2.0](LICENSE).
