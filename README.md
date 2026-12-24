<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.png">
  <img src="docs/images/logo-light.png" alt="Nexus Command" width="380">
</picture>

### Fix the process. Then automate.

Open-source workspace for improving your company's processes.<br>
It runs on your own computer, and you choose the AI model.

[![CI](https://github.com/ASRtech-dev/nexus-command/actions/workflows/ci.yml/badge.svg)](https://github.com/ASRtech-dev/nexus-command/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache_2.0-0ea5e9)](LICENSE)
[![Runs with Docker](https://img.shields.io/badge/runs_with-Docker-0b1623?logo=docker&logoColor=white)](#get-started)
[![Automation: n8n](https://img.shields.io/badge/automation-n8n-ea4b71?logo=n8n&logoColor=white)](infra/n8n/README.md)

[Watch](#watch) · [What it does](#what-it-does) · [See it](#see-it) · [Get started](#get-started) · [Docs](#documentation) · [Español](#en-español)

</div>

## Watch

<table>
<tr>
<td width="50%" valign="top">
<a href="https://cdn.jsdelivr.net/gh/ASRtech-dev/nexus-command@main/docs/videos/follow-the-work.mp4"><img src="docs/images/follow-the-work.webp" alt="Preview: a manual Excel step is found, removed, and the approved process becomes an n8n draft"></a>
<br><b><a href="https://cdn.jsdelivr.net/gh/ASRtech-dev/nexus-command@main/docs/videos/follow-the-work.mp4">▶ Follow the work</a></b> · 37 s<br>
One process, from evidence to an n8n draft.
</td>
<td width="50%" valign="top">
<a href="https://cdn.jsdelivr.net/gh/ASRtech-dev/nexus-command@main/docs/videos/inside-the-guardrails.mp4"><img src="docs/images/inside-the-guardrails.webp" alt="Preview: personal data is replaced before AI use, sources are compared and a release gate is checked"></a>
<br><b><a href="https://cdn.jsdelivr.net/gh/ASRtech-dev/nexus-command@main/docs/videos/inside-the-guardrails.mp4">▶ Inside the guardrails</a></b> · 50 s<br>
Data protection, checked numbers and approvals.
</td>
</tr>
</table>

Select a preview to play the full video with sound (served by jsDelivr; the files are in [docs/videos](docs/videos)). The companies, people and figures are fictional.

## What it does

- **Evidence to process map.** Upload audio, PDF, Word, e-mail, CSV or text. Nexus indexes it for search (RAG) and drafts the current process for you to review.
- **Analysis computed in code.** 17 process-improvement methods, ROI scenarios, risk scores and critical path are calculated by Python and TypeScript, not by the AI model.
- **Improved process and documents.** Design the To-Be version, compare it with today's, and issue versioned procedures.
- **Automation with n8n.** Export a process as an inactive n8n draft, and use the 10 included workflows for folder intake, alerts, reviews and e-mail.
- **People decide.** AI output is a draft. Publishing, approving and sealing reports need a person to confirm.

## See it

All screenshots show the app itself with Northline Industrial Supply, a fictional company. The figures are estimates for that example.

![Command Center with the company's process catalog, next action and work in progress](docs/images/command-center.png)

**Follow one process from evidence to results.** The overview shows which version is in use, what is left to do and how the new design compares with today's process.

![Process overview with the eight stages and a before and after comparison](docs/images/process-overview.png)

**See who does what.** The current process as a swimlane map, with handoffs, bottlenecks and the critical path.

![Swimlane map of a customer order process](docs/images/current-map.png)

<details>
<summary>More screens: diagnosis, release gates and setup guide</summary>

**Diagnosis:** process score, projected savings and a recommendation for each step, calculated in code.

![Diagnosis with process score, savings and step action plan](docs/images/diagnosis.png)

**Release gates:** a rollout stays at "No go" while a required check is missing.

![Release gate with a No go result](docs/images/release-gates.png)

**Setup & guide:** the state of your installation and the steps for your first process.

![Setup and guide page with the installation status](docs/images/setup-guide.png)

</details>

## Get started

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or Docker Engine with Compose), [Node.js](https://nodejs.org) 22.22 or newer, and about 10 GB of free disk space.

```bash
git clone https://github.com/ASRtech-dev/nexus-command.git
cd nexus-command
npm run setup
npm start
```

On Windows you can double-click `Setup_Nexus_Command.bat` the first time and `Iniciar_Nexus_Command.bat` afterwards.

The wizard asks its questions in English or Spanish. It creates the folders and security keys, connects your AI model, sets up document search, starts the database, backend, n8n and a test mailbox, and imports the workflows. You can run it again at any time: it keeps your data and keys. `npm run setup:check` shows what is working.

Then open the address the wizard shows (normally <http://localhost:5173>). **Setup & guide** in the menu takes you through your first process.

| Command | What it does |
| :--- | :--- |
| `npm start` | Start everything |
| `npm run stop` | Stop the containers and keep the data |
| `npm run setup:check` | Check the installation |
| `npm run backup` | Save both databases in `backups/` |

## Use your own AI model

Choose Ollama, LM Studio, Google Gemini, OpenAI, Mistral, OpenRouter or any server compatible with the OpenAI API in the wizard. The app and the included n8n workflows all use that model. Without a model, Nexus works with its rule-based results. See [AI models](docs/AI_MODELS.md).

## Privacy and its limits

Before text goes to an AI model, Nexus replaces names, e-mails, phone numbers, bank accounts and tax IDs with placeholders, and checks the message again before sending it. This is reversible pseudonymization, not anonymization.

- Name detection can miss people, companies and addresses written in free text. Add sensitive terms to each company's blocklist, and use a local model for confidential material.
- AI nodes you add to your own n8n workflows send data directly to their provider, without this filter.
- Using Nexus does not by itself make you GDPR compliant.
- All ports listen on `127.0.0.1` only. The project is designed for a computer or a trusted internal machine, not for direct exposure to the internet. See [SECURITY.md](SECURITY.md).

## Documentation

- [Product documentation](docs/DOCUMENTATION.md) and its [four chapters](docs/guide/)
- [AI models](docs/AI_MODELS.md)
- [n8n workflows](infra/n8n/README.md)
- [Contributing](CONTRIBUTING.md)

The sample companies, people and documents in this repository are fictional.

## En español

Nexus Command es un espacio de trabajo de código abierto para mejorar los procesos de tu empresa. Reúne evidencias (entrevistas, documentos, correos), las convierte en un mapa del proceso, mide qué conviene mejorar, ayuda a diseñar la versión nueva y prepara su automatización en n8n. Funciona en tu ordenador con Docker y tú eliges el modelo de IA.

Los [dos vídeos](#watch) (en inglés) y las [capturas](#see-it) muestran la aplicación con una empresa ficticia.

Necesitas Docker Desktop, Node.js 22.22 o superior y unos 10 GB libres. Descarga el proyecto y ejecuta:

```bash
npm run setup
npm start
```

En Windows puedes hacer doble clic en `Setup_Nexus_Command.bat` la primera vez y después en `Iniciar_Nexus_Command.bat`. El asistente está en español e inglés, y dentro del programa tienes **Instalación y guía** en el menú.

Antes de enviar texto a la IA, Nexus sustituye los datos personales que detecta por etiquetas. Es seudonimización reversible, no anonimización: puede no detectar algún nombre o dirección. Para material confidencial, usa un modelo local.

## License

Created by **Alejandro Sanchez Ramirez**. Copyright 2026. Licensed under the [Apache License 2.0](LICENSE).
