# Changelog

## 3.56.1

- Automatically detect legacy non-`team-approval-review` primary Sessions on `sec` (such as pre-3.56 chat Sessions with `agentPreset: null` or tools) during startup and approval handling, archive them as secondary without deleting history, and create a fresh tool-free `team-approval-review` primary Session.

## 3.56.0

- Automatically pre-create a persistent tool-free member native Session for `sec` on both new and upgraded teams, managed through the same session controls as other members.
- Run new approval reviews directly in `sec`'s member native Session instead of creating per-request `session-team-review-*` Sessions, while keeping historical review Sessions and audit records preserved and viewable.
- Reject ordinary team chat messages, member `team ask` calls and task assignments addressed to `sec` so it only handles approval requests.

## 3.55.1

- Automatically withdraw a member's supervisor alert once the member recovers, including after switching native Sessions, team sessions, or models/providers, and clear stale error states and removed-member alerts.

## 3.55.0

- Run each eligible approval in a dedicated tool-free native Session. Bind the first turn to its original request and release the Agent after review.
- Open a matching review from **Progress** without adding the reviewer to a team conversation.
- Distinguish pre-review protection, explicit handoffs and unresolved reviews on approval cards. Historical summaries remain available without backfilling Sessions.

## 3.54.0

- Search indexed native Sessions alongside team messages. Open the exact matching main, thread or archived Session and keep the active member route intact.
- Copy formatted selections as Markdown and preserve verbatim text selected inside code.
- Discover workspace directories from Host environments, exclude attached foreground jobs from background counts and defer to the native queued-message control.
- Narrow focus selectors to reduce work on long transcripts. Restore the draft and warn about possible delivery when saving a sent message fails.

## 3.53.2

- Filter team message search by one or more members (including yourself), with support for browsing selected authors without a keyword and accurate sender attribution for member-to-member requests.
- Display recipient labels on every message in team conversations, including messages addressed to you and multi-recipient user messages.

## 3.53.1

- Clarify least privilege, evidence for approval requests, and how to maintain reusable member experience.
- Match review observations to the active native tool call and classify handoffs without saving model replies. Show the reviewer's own audit summary in **Progress**.
- Explain session and thread reuse, shared data and composer syntax.

## 3.53.0

- Choose initial members and a leader in the Team panel or configure `initialMembers` and `initialLeader` for the first team.
- Keep member IDs across renames. Resolve current names before unique former names in mentions and team actions. Protect the approval role during renames and leader changes.
- Ship [Chinese](docs/AGENTS.zh.md) and [English](docs/AGENTS.md) team guides. Set `guideLanguage: en` to switch from the Chinese default.
- Document global and workspace instructions, session memory and shared member experience.

## 3.52.0

- New teams include a dedicated `sec` reviewer. Each approval is reviewed independently, with unresolved requests handed to the user.
- Include a shared [team guide](docs/AGENTS.zh.md) for native and Codex members. Existing teams and user instruction files are preserved.
- Explain manual review registration, optional discovery and self-hosted credentials.

## 3.51.0

- Read workspace HTML and Markdown in the embedded viewer. Document links retain the source session across deployments.
- Use DSH Web 0.4.0-rc.1 authentication for the Team API. Only the Host owner can access team data and terminals. Pending requests end when the authenticated session expires.
- Resolve model routes and tool presets from the active DSH Host. Codex members use the Host account's permissions without Codex sandboxing or interactive approval for new and resumed threads, including fallback CLI runs. Enable them only in trusted, isolated environments.
- Keep native session recovery, background job counts, message history, session-specific follow-ups and reviewer registration.
- Support GitHub pull requests alongside GitLab merge requests. Distinguish task numbers from review references and reject ambiguous review updates.
- Accept optional JSON job snapshots, Markdown or JSON ledgers and webhook notifications. Scope credentials to their configured hosts.
- Provide an installable Web bundle with localized metadata and a workspace terminal.
