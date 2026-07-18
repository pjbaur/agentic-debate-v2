# agentic-debate-v2

Event-sourced AI debate system. Core rebuild — see
`docs/superpowers/specs/2026-07-16-agentic-debate-v2-design.md`.

## Requirements

Node 20-22. `better-sqlite3` is a native module with no prebuilt binary for
Node 23+, and its source compile fails against those V8 headers. `mise.toml`
pins 22.22.3; run `mise install` if you use mise, or otherwise ensure `node
--version` reports 20.x-22.x before `npm install`.
