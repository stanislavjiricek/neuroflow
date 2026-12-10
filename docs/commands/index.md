---
title: Commands
---

# Commands

Run commands with `/neuroflow:<command>` in any project folder. Always start with `/neuroflow:neuroflow`.

---

## The research pipeline

neuroflow models a complete neuroscience research lifecycle. Commands pass context to each other through `.neuroflow/` project memory, so each phase picks up where the last left off.

```mermaid
flowchart LR
    A["/ideation"] --> B["/experiment"]
    A --> C["/grant-proposal"]
    B --> D["/tool-build"]
    D --> E["/tool-validate"]
    E --> F["/data"]
    F --> G["/data-preprocess"]
    G --> H["/data-analyze"]
    H --> I["/paper"]
    I --> J["/review"]
```

!!! tip
    You don't have to follow the pipeline in order. Jump to whichever phase you're in — neuroflow will read your project memory and orient itself.

---

## Entry points

| Command | What it does |
|---|---|
| [`/neuroflow`](neuroflow.md) | Main entry point — scans your project, sets up `.neuroflow/`, or shows current status |
| [`/setup`](setup.md) | Integration wizard — Google Workspace, optional Miro (added with `claude mcp add`, never a token in chat), and an Anthropic-compatible LLM gateway |
| [`/migrate`](migrate.md) | After a plugin update, convert the project, your flowie and the team hive to the current format — plan first, writes after you agree |

---

## Research pipeline

| Command | Phase | What it does |
|---|---|---|
| [`/ideation`](ideation.md) | ideation | Brainstorm, literature search, formalize a research question, write proposal |
| [`/preregistration`](preregistration.md) | preregistration | Pre-register study design and analysis plan on OSF or AsPredicted; log deviations |
| [`/grant-proposal`](grant-proposal.md) | grant-proposal | Full grant application — aims, significance, innovation, approach, budget |
| [`/finance`](finance.md) | finance | Budget planning, expense tracking, financial reports, and grant compliance |
| [`/experiment`](experiment.md) | experiment | PsychoPy paradigm, recording setup, LSL/marker configuration |
| [`/tool-build`](tool-build.md) | tool-build | Build lab tools — real-time systems, BCI, acquisition pipelines |
| [`/tool-validate`](tool-validate.md) | tool-validate | Testing pipeline for timing, markers, data output, edge cases |
| [`/data`](data.md) | data | Data inventory, BIDS validation, format conversion |
| [`/data-preprocess`](data-preprocess.md) | data-preprocess | Filtering, ICA, epoching, artifact rejection, QC |
| [`/data-analyze`](data-analyze.md) | data-analyze | ERPs, time-frequency, connectivity, decoding, GLM |
| [`/paper`](paper.md) | paper | Unified manuscript writing — draft section by section, write→critique loop |
| [`/review`](review.md) | review | Peer review a colleague's paper — structured referee report |
| [`/poster`](poster.md) | poster | LaTeX conference poster from project memory — template (A0 portrait or landscape, A1 portrait, 90×120 cm, 48×36 in), QR code, poster-critic review loop |
| [`/notes`](notes.md) | notes | Live note-taking — capture rough input, reformat into a clean document |
| [`/write-report`](write-report.md) | write-report | Generate a structured report from `.neuroflow/` for any phase or the whole project |

---

## Brain simulation

| Command | What it does |
|---|---|
| [`/brain-build`](brain-build.md) | Assemble a computational brain model — neuron models, network topology, connectivity, simulation framework setup |
| [`/brain-optimize`](brain-optimize.md) | Run a parameter search or fit the model to experimental data |
| [`/brain-run`](brain-run.md) | Run the model as a simulation — configure run parameters, launch, and collect outputs |

---

## Memory & team

| Command | What it does |
|---|---|
| [`/flowie`](flowie.md) | Personal research OS — a private GitHub repository for your research profile, cross-project task board, project registry and personal wiki |
| [`/hive`](hive.md) | Team layer — a shared GitHub org repository for research directions, explicit knowledge sharing and team-aware recommendations; never shares personal project data on its own |
| [`/tasks`](tasks.md) | The 3-tier Kanban task board — view, add, move, complete and archive tasks at project, flowie (personal) or hive (team) level |
| [`/meeting`](meeting.md) | Meetings — schedule, prepare agendas with project context, send calendar invites, take structured notes, and turn action items into tasks, at project, flowie or hive level |
| [`/live`](live.md) | Talk to Claude Code — what you say to neuroflow goes into the Claude in front of you, or the one you used last, as a typed prompt; the answer is read back; transcribed on your machine; needs the mod |
| [`/app`](app.md) | The neuroflow app — a local cockpit in your browser beside Claude Code for the project, its hive and your flowie; syncs with git, pushes to the team only what you confirm or what live sync covers |
| [`/wiki`](wiki.md) | Project-level shared knowledge base — an LLM-maintained wiki at `.neuroflow/wiki/`, git-tracked and shared with collaborators (`/flowie --wiki-*` and `/hive --wiki-*` keep the personal and team wikis) |

---

## Utility commands

| Command | What it does |
|---|---|
| [`/ethics`](ethics.md) | Ethics and IRB workflow — protocol submissions and amendments, versioned consent forms, approval status and expiry; the hard gate before any human data collection |
| [`/git`](git.md) | Context-aware git utility — smart push/pull, commit message generation, branch management, and PR creation with shorthand aliases |
| [`/pipeline`](pipeline.md) | Define and run a multi-step research pipeline — one step per invocation from a saved plan; interactive by default, or `--executor` for brutal mode (no questions) |
| [`/glia`](glia.md) | Optional background automation on one machine — runs approved recipes when new data settles or on a schedule, within limits; never commits or pushes |
| [`/autoresearch`](autoresearch.md) | Open-ended improvement loop for any research artifact — one focused change per iteration, judged against the current best, kept or reverted, with a per-loop wiki as memory; stops at the caps you set or when you stop it |
| [`/output`](output.md) | Export project memory or the whole project — pack as a zip archive or copy to a folder for sharing, archiving, or handoff |
| [`/slideshow`](slideshow.md) | Build a presentation from selected areas of the project — pick phases, figures and key findings, get a structured slide deck ready to export |
| [`/search`](search.md) | Lightweight scoped search — use `memory:` to search `.neuroflow/` or `project:` to search the codebase |
| [`/interview`](interview.md) | Interview preparation from either side — generate tailored questions, run practice Q&A, evaluate readiness |
| [`/phase`](phase.md) | Show the phase map and switch phase — a picker with the neuroflow mod |
| [`/dashboard`](dashboard.md) | The project at a glance — phase map, deadlines, integrity state, task board, autoresearch loop |
| [`/news`](news.md) | What's new in neuroflow — the changes you have not seen yet, one version's, or the whole changelog |
| [`/doctor`](doctor.md) | Health check of the setup around a project — tools, backups, storage location, contracts, and whether the mod is live |
| [`/sentinel`](sentinel.md) | Full audit of `.neuroflow/` — deterministic checks first (`nf_check.py`), then drift, broken references, preregistration vs progress |
| [`/quiz`](quiz.md) | Neuroscience quiz — flashcards, pub quiz, or rapid-fire throw questions |
| [`/fails`](fails.md) | Log dissatisfaction — record plugin behavior, science quality, or UX issues; optionally opens a GitHub issue |
| [`/idk`](idk.md) | Personal support companion — decompress, break down overwhelming tasks, or just chat |

---

## How commands work

Every command follows the same lifecycle:

1. **Read skills** — Claude loads the phase-specific skill (e.g. `neuroflow:phase-ideation`) for domain guidance
2. **Read project memory** — Claude reads `project_config.md` and `flow.md` to orient itself
3. **Do the work** — Claude interacts with you to complete the phase task
4. **Write outputs** — Results go into the phase subfolder inside `.neuroflow/`
5. **Update memory** — `flow.md` and `project_config.md` are updated; a session entry is appended

This means every command is context-aware — it knows your research question, your modality, your tools, and what's been done before.
