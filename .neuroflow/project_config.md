---
nf_schema: 1
project_name: neuroflow Claude Code plugin
active_phase: tool-build
hive_repo: techmehgroup/techmeh_hive
recommended_phases: []
plugin_version: 0.2.40
flowie_profiles:
  - handle: stanislavjiricek
    repo: stanislavjiricek/flowie
---

# neuroflow — project config

**Repo:** https://github.com/stanislavjiricek/neuroflow

## Description

End-to-end agentic research workflow plugin for neuroscience teams. Covers the full pipeline from hypothesis formulation to manuscript submission. neuroflow is developed as a neuroflow project: this folder is its memory (decisions in `reasoning/`, release plans in `tool-build/`, the sentinel-dev report in `sentinel-dev.md`).

Project registry entry: `projects/AI_implement.md` in the hive and in flowie.

## Workspace

The maintainer develops from a workspace folder that holds this repo next to notes and the intro-video project. The workspace is a separate neuroflow project with its own memory; this folder holds plugin development only. `sessions/` and `fails/` stay local (gitignored / excluded).

## Structure

- **skills/** — agent-invoked skills (SKILL.md per folder)
- **commands/** — slash commands (one .md per command)
- **agents/** — autonomous agent definitions
- **hooks/** — event hooks (hooks.json) and the mod layer
- **.claude-plugin/** — plugin manifest (plugin.json, marketplace.json)

## Tools & tech

- Claude Code plugin system
- MCP: bioRxiv, PubMed, Miro, Context7
- Hooks: PostToolUse (ruff formatter)

## Output paths

| Phase | Output path |
|---|---|
| tool-build | the repo root |
