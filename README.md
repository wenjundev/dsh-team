# DSH Team

[中文](README.zh.md) · [Plugin details](docs/DETAIL.md) · [Changes](CHANGELOG.md)

DSH Team adds shared conversations, tasks, workspaces and code review to DSH Web. Native members keep separate conversation contexts by team session and thread.

> **Enable Codex members only in a trusted, isolated environment.** Codex commands run with the Host account's permissions, without the Codex sandbox or interactive approval. A workspace sets the working directory and does not confine file access. Use a dedicated account with only the files, network access and credentials the team needs.

## Install in a separate Web profile

Use DSH Web `0.4.0-rc.1`, Node.js `^24.22.3 || >=26.13.1` and pnpm. The plugin uses Node.js built-ins and React from the DSH Web loader. No additional npm runtime dependencies are required.

Run these commands from a clean checkout in a new shell. The example creates a fresh home for the profile and its data. The printed Web URL can grant access to the Host. Keep it private.

```sh
repo="$PWD"
export DSH_HOME="$(mktemp -d)"
dsh --profile team-demo --from-default-profile web --dump-config > /dev/null
dsh plugin --profile team-demo add "$repo"
dsh --profile team-demo --dump-config > /dev/null
dsh --profile team-demo --host 127.0.0.1 --port 0 --no-open
```

To install a local tarball, run `npm pack` in the checkout and use `dsh plugin --profile team-demo add "$repo/dsh-team-3.55.0.tgz"` in place of the directory installation. Uninstall with `dsh plugin --profile team-demo remove dsh-team`. The data directory is retained. Use a fresh profile name for initialization because `--from-default-profile` can reset an existing profile.

## Start collaborating

1. Open **Team** in the sidebar. By default, the initial team has a `main` session with `a`, `b` and `c`. Member `a` leads the team. The separate `sec` member reviews approval requests. Add local workspaces in team settings.
2. Configure a model in DSH. Choose the member's provider, model and reasoning effort. The model list comes from `llm.listProviders()` and `llm.listModels()`. Catalog availability is separate from a successful inference. The plugin also observes turn errors and retries.
3. Send `@b review the patch` or select several recipients. Use `@b /new …` for a fresh context. The current workspace, global and project `AGENTS.md`, the plugin's built-in team guide and member memory contribute to context. Archive and restore sessions in the session view.
4. Create a task, assign an owner and add collaborators. Refer to it as `task #2`. Review progress, results and history in the board. A human confirms completion.
5. Save messages and document links in the notepad, inspect background jobs or open a workspace terminal.

A member can call the native `team` tool. Useful examples include `team(action="members")`, `team(action="tasks", status="all")`, `team(action="ask", member="b", message="Check task #2")` and `team(action="mergeRequests")`. Asynchronous delegation with `wait=false` requires enabled leader follow-ups. A pending request still needs a reply.

## Team sessions and native Sessions

The panel shows the team conversation. Each member's model receives messages addressed to that member, along with selected context such as referenced tasks, thread roots and memory. A visible message does not automatically reach every model.

Suppose Mia and Leo both participate in Development and Review. S1 through S4 below stand for four distinct native DSH Session IDs.

| Main conversation | Mia | Leo |
| --- | --- | --- |
| Development | First delivery creates S1, later messages reuse S1 | First delivery creates S2, later messages reuse S2 |
| Review | First delivery creates S3, later messages reuse S3 | First delivery creates S4, later messages reuse S4 |

- **Creation and reuse.** Joining alone creates no native Session. Return to Development and message Mia again to continue S1 while the mapping is valid. Renaming preserves IDs. Routing uses the team, team session, member and thread IDs.
- **Threads.** The first delivery to a member in each thread creates a separate native Session for that member. Further replies there reuse it. The member receives the root message without the full main conversation history. Board maintenance uses its own internal Session.
- **Reset.** Sending Mia a message with `/new` archives her old native Sessions for the main conversation and every thread in the current team session. New contexts are created on demand. Other members, other sessions, team messages and memory files are unaffected.
- **Shared data.** Each team session keeps its own messages, threads, participants, coordinator and workspace choice. A member shares session memory across that session's threads and personal experience across sessions of the same team. The task board, notepad, review tracker and workspace list belong to the team. Sessions that use the same directory share its files. Changing the working directory preserves the native conversation.
- **Other backends.** Codex members use a Codex thread for each corresponding conversation. Resume requires the same working directory and a recoverable thread. `/new` resets the member's main and thread mappings within that team session. Each request that reaches the approval model gets a new native DSH Session for `sec`, separate from member chats, threads and all previous reviews.

## Search, copy and send

- Enter a keyword in **Search team sessions** to search the last 120 messages in each unarchived team session. **Search more** adds the current session’s full history, including threads. Select authors to browse team messages without a keyword.
- **Include native** requires the Host’s full-text index and a keyword. Results marked **Native** may include tool calls and output. Selecting members limits native hits to their Sessions. Selecting only yourself searches prompt fields, which may include delegated input. Opening a hit restores only that native Session if archived. It does not change the member’s primary Session.
- Copy a selection from chat to preserve headings, lists, tables, quotes and complete links in Markdown. A selection inside a single inline code span or code block copies the original text verbatim.
- A pending bubble appears while the composer clears. The client keeps a local draft until the Host confirms the save. If saving fails, a member may already have received the message. Check the conversation before resending the retained draft.

## Chat composer syntax

Assume Oak and Pine are team members. Type `@`, use ↑ or ↓ to select a suggestion, Tab or Enter to accept it, and Esc to dismiss it. Without suggestions, Enter sends and Shift+Enter inserts a line break. At the start or end of the draft, ↑ or ↓ recalls messages sent in this session or thread.

| Input or action | Effect |
|---|---|
| Plain text | Sends to the selected recipient. Automatic selection prefers the participating team leader, then the session coordinator, then the first eligible participant. Explicit mentions take priority. |
| `@Oak Check the results` | Names are case-insensitive. A named team member who has not joined this session is added on send. |
| `@Oak @Pine Check the results` | Both receive the same instruction separately. Leave only whitespace between names. A comma counts as text. |
| `@Oak Check inputs @Pine Check outputs` | Each receives their own segment. Put instructions after a name. Text before the first name is dropped when the message splits. |
| `@all Report progress` | Broadcasts the full message to current participants except approval reviewers. Mixing it with individual names still broadcasts. |
| `\@Oak` or `＠Oak` | Prevents a mention. The backslash stays in the sent text. Quotation marks, Markdown blockquotes, inline code and fenced blocks do not suppress mentions. |
| `@/tmp/` or `@//src/` | Completes absolute paths or paths within the current session workspace. Selecting a folder drills down. Selecting a file inserts its absolute path prefixed with `@` and does not upload it. |
| `/task Check results` | At the start, creates a to-do directly without sending a chat message. The first line is the title and later lines form the description. Mentions and `/new` stay literal. |
| `@Oak /task Check results` | Sends Oak a request to create a task. Creation depends on the member using the appropriate tool. |
| `@Oak /new Reassess` | Resets the target member’s context in the main conversation and every thread of this team session. Previous native sessions are archived and team messages are retained. |
| `#7`, `任务 7`, `task #7` | Refers to an existing task. Only the team leader, its assignee and its collaborators receive the extra task context. |
| `PR #7` or `!7` | Refers to a GitHub PR or GitLab MR. A number alone does not register a new review. |
| `[Guide](html-viewer?path=docs%2FAGENTS.md)` | Opens a document in the source session’s workspace. URL-encode the path. Ordinary Markdown links, blockquotes and checkboxes are presentation features. |
| ↳ next to a message | Starts or opens a thread. Replies carry the root message. Routing still uses a mention, a manual choice, the participating leader, the coordinator or the first eligible participant, in that order. Check the recipient button even when replying in a thread. |

Separate names from adjacent words with whitespace or punctuation such as a comma or colon. A period also counts as a boundary. Current names take priority over valid, unambiguous former names. Conflicting aliases block sending. Unknown names and `@user` do not select recipients. If no valid mention remains, the default recipient still receives the message. Escape each name separately when quoting examples.

`/task` and `/new` are case-insensitive. Use a space or Tab before the following text. A line break alone does not work. Use `/new` as a separate token at the start, within the message or at the end. It needs a message to send. In a split message, a directive inside a segment applies to that segment. A single directive before all names applies to every segment. Use the controls to stop or resume work. The team composer treats `/stop`, `/resume` and `/thread` as plain text.

A member’s reply forwards the full reply once to each explicitly named fellow participant in the current session. It does not add members or expand `@all`. The native tool `team(action="ask", member="Pine", message="Check the results")` addresses a specific participant. Its message is not parsed again for segments or directives. An assignee can send a standalone `Task 7 done` in the task’s session to request review. Final completion requires user confirmation.

## Choose members and a team leader

1. Open the team switcher on the left and select **New team**. Enter a team name and type `Mia, Leo, Kai` in **Initial members (optional)**. The form accepts commas, Chinese commas and the `、` separator.
2. Select **Leo** as **Team leader** and click **Create**. All three members join `main`, with Leo as its first coordinator. The first listed member leads by default. Leave the list blank to add members later. The first ordinary member you add becomes the leader.
3. To rename Leo, hover over the member row, select **Edit member profile**, change **Name** to **Robin** and click **Save**. Try `@Robin check the report`. The member ID, tasks, sessions and memory stay with Robin.
4. To change leaders, open **Edit member profile** for Kai and click **Set as team leader**. Existing session coordinators stay in place. If the leader participates in the current session, messages without a mention or a manually selected recipient go to the leader by default.

Names must be unique ignoring case, contain 1 to 80 characters and exclude `@` and control characters. The names `all` and `user` are reserved. Only approval reviewers may use `sec` or `security`. Reviewers cannot lead a team, and renaming cannot change the approval role. An invalid roster or leader leaves the current team intact and creates no new team.

Mentions and `team(action="ask", member="Robin", message="Check the report")` prefer current names. If another member takes the name Leo, `@Leo` reaches only that member. A remembered former name works only when it identifies one member. If it is ambiguous, use the current name. The composer keeps your unsent draft.

## Team instructions

- **Global rules** come from `$DSH_HOME/AGENTS.md`, or `~/.dsh/AGENTS.md` when `DSH_HOME` is unset. Maintain personal preferences there.
- **Workspace rules** come from `AGENTS.md` in the session workspace. Native members receive global rules, workspace rules and the built-in guide in that order. Approval reviewers use the requesting session's workspace. Codex receives global rules and the guide in `developer_instructions`. Its CLI reads project files such as `AGENTS.override.md` or `AGENTS.md`.
- **Built-in rules** use the [Chinese guide](docs/AGENTS.zh.md) by default. Set `guideLanguage: en` in the plugin configuration below for the [English guide](docs/AGENTS.md). Each path loads only the selected guide and uses matching headings. Explicit user instructions and the user's own files take precedence. The plugin leaves those files in their original language and never rewrites them. To change a packaged guide, edit that template and repack the plugin.

## Memory and experience

The plugin records results automatically. Members or users can distill those records into reusable guidance. Each member's files are under `<dataDir>/teams/<teamId>/members/<memberId>/`.

- After a native or Codex turn, the plugin saves task and answer excerpts in `sessions/<sessionId>/memory.md`. It skips greetings, very short answers and recent duplicates. Older entries rotate into `memory-archive.md` in the same directory.
- When a task moves to `done` with an assignee and a nonempty result, its title and result go to the assignee's `skills.md`. That member shares this file across sessions in the same team. A fresh context receives a selection of recent and relevant entries.
- Native members can save a lesson with `team(action="remember", kind="skills", note="Check record counts before export")` and search both files with `team(action="recall", kind="both", query="export")`. Codex members can give a native member the conclusion to record because they have no `team` tool.

Search first and check the environment, version, evidence and scope. `recall` searches only the current member’s records, including the current session’s memory archive. `remember` appends entries. Date corrections and identify the entries they replace. Keep unverified details in the task record.

The plugin does not automatically update global or workspace `AGENTS.md` files or read or maintain a personal `$DSH_HOME/experience/` directory.

## Approval routing

Each new team starts with `sec`, and both new and upgraded teams automatically pre-create a persistent tool-free member native Session for `sec` once an available native model is configured. Session management for `sec` (opening, switching models, resetting, archiving and restoring) works like other members, while `sec` never becomes leader, never receives ordinary team chat or member `team ask` messages, and cannot be assigned tasks. To enable reviews on an existing team without one, add a member named `sec` or `security` and select an available native DSH model. Names are case-insensitive. Use one reviewer per team. Remove the reviewer to send future requests directly to the user.

Start with the least privilege needed. Try directory listings, file searches and workspace edits with default permissions. Avoid routine requests for `danger-full-access`. A `justification` without the corresponding `sandbox_permissions` fails validation before execution. Correct the arguments and retry the authorized ordinary read with defaults. For an actual restriction, verify scope and impact, explain the target, restriction and effects, and request only the necessary one-time permission when the tool permits it. Never use argument correction to bypass a denial.

Ordinary members continue in their own conversations. For each `approval/request` routed to the team, the plugin first checks reviewer identity, model availability and the material it can safely provide. It prefers the reviewer's native model and tries the Host default if the selection is incomplete. Requests with no reviewer, self-review or unsafe input go to the user.

Each eligible request runs sequentially as a tool-free turn inside `sec`'s member native Session (new approvals no longer create separate `session-team-review-*` Sessions). It receives the fixed approval policy, global and requesting workspace rules, the selected team guide, the reviewer's prompt and the information needed for this operation. User rules take precedence over the guide. Reviews receive no team chat history or member memory, and earlier decisions cannot authorize a new request. The requester must supply the basis, scope and effects because the reviewer cannot investigate with tools.

The plugin matches tool events by native Session, call ID and tool. For simple commands and file operations it reports limited information about scope, operation and possible effects. Path checks are lexical and do not resolve symlinks or read files. Complex commands, potential whole-file overwrites and unclear scope cannot be approved from a justification alone. An authorized ordinary read with verified effects need not go to a human solely because the path is outside the workspace. Registering another workspace grants no write permission. Assess a cross-workspace write separately.

Only a complete reply bound to the original request, turn, native Session and input message can settle the operation. The plugin confirms that the record was written to `sec`'s Session before acting. A grant applies once. An explicit rejection stops the operation. Mismatches, additional input, tool calls, invalid responses, failed writes and a two-minute timeout cannot grant access. Late replies cannot override a human handoff. Cancelling the original request removes the pending approval.

**Review history.** Open `sec`'s native Session directly from the member list, **Progress** or **Sessions**, or click **Open review Session** on an audit row in **Progress**. Approval requests and validated decisions are recorded in `sec`'s conversation; ordinary team chat cannot reach `sec` or authorize an operation. Historical `session-team-review-*` Sessions from earlier releases are preserved and remain viewable from **Progress**. Viewing a record, sending a manual message or reopening an old Session cannot authorize another operation. Team search excludes approval Sessions.

Cards distinguish pre-review protection, an explicit handoff by the reviewer and an unresolved review. Requests stopped before Session creation and older audit-only entries have no native Session link. Interrupted reviews can contain just an input or an error. The plugin retains the validated model verdict without showing private reasoning or free-form explanations.

The decision log is `<dataDir>/approval-audit.jsonl`. A `null` value for `teams[].approvalReviewerId` in `/team/api/state` means no reviewer is configured.

| Audit field | Meaning |
| --- | --- |
| `reviewStage` | `precheck` precedes model review. `review` means the model review started. A `reviewSessionId` links a native record when available. |
| `decision` | `auto_allow` permits one call, `auto_reject` refuses it and `escalated` hands it to a human. Human decisions have separate entries. |
| `reviewCode` | `model_escalated` means the model explicitly requested human judgment. `invalid_json`, `invalid_response` and `incomplete_response` mean a parsing error, invalid structure or events, and an abnormal or missing finish, respectively. |
| Other handoffs | `missing_evidence`, `uncertain_operation`, `unsafe_context` and `context_changed` indicate a missing match, uncertain effects, unsafe review input or changed context. `reviewer_unavailable`, `reviewer_error` and `review_timeout` indicate an unavailable reviewer, a failed call or a timeout. |
| No independent reviewer or legacy entries | `escalated_no_reviewer` covers `no_reviewer` and `self_review`. Progress shows `unclassified` when an older record has no specific reason code. It cannot establish that the model requested a handoff. |

**Permission boundaries.** Keep a DSH policy that requests approval when needed. Only requests reaching the plugin go through `sec`. The `danger-full-access` preset lets permitted operations run without prompts. Its `never` approval policy rejects any remaining requests before the team receives them. The separate Codex CLI and the workspace terminal operate outside this review path. The Team API requires an authenticated Host owner. Terminals run as the Host account. Restrict access to the Web profile and data directory.

## Built-in document reader

In the source session, choose **Add document** in the notepad, enter an HTML or Markdown file path inside the workspace and save it. You can also use a link such as `html-viewer?path=reports%2Fweekly.md&theme=auto&outline=0#summary` in a message or a note. URL-encode the file path. Choose `light`, `dark` or `auto` for `theme` and use `outline=0` to hide the outline.

Open a saved document inline, detach it into a separate window, open a new tab or copy its link. The notepad stores a relative reference. Opening or copying a link uses the current site and mount prefix while preserving the source team and session, query parameters and fragment. Older links inherit the source session when opened from its context. Ordinary external links stay unchanged. The reader is included. Avoid registering another handler for `/html-viewer`.

The built-in reader requires Linux and access to `/proc/self/fd` to verify each open file. It rejects requests on unsupported Hosts. Only an authenticated Host owner can read files. Direct links require a valid source session. The reader accepts regular `.html`, `.htm`, `.md` and `.markdown` files up to 16 MiB inside that session's workspace. Parent traversal and symlinks outside the workspace are rejected. The bundled Marked library renders Markdown. Documents run inside a sandboxed iframe. Inline scripts can run in isolation. The frame blocks access to the Host page and its storage, remote subresources and fetch requests. Embed images and other assets in the document.

## Workspace terminal

Press `Ctrl+T` or `⌘T` to open or restore the terminal. In Team it opens in the workspace drawer. Over a native Session it opens as an overlay. Press the shortcut again while the terminal is visible to create another tab. Select text to copy it. `Esc` hides the terminal and keeps the shell running. Use `exit` or `Ctrl+D` at an empty shell prompt to end that tab. Other tabs stay open.

## Configuration

The bundle inserts the `team` entry in `cordis.patch.yml`. To override it, place a row like this in the **profile's** `cordis.patch.yml`. A later patch replaces the entire `config` object. Omit optional keys you do not need.

```yaml
- id: team
  config:
    dataDir: /absolute/path/to/team-data
    defaultCwd: /absolute/path/to/workspace
    defaultProvider: my-provider
    defaultModel: my-model
    initialMembers: ["Mia", "Leo", "Kai"]
    initialLeader: "Leo"
    guideLanguage: en
```

| Setting | Default and behavior |
| --- | --- |
| `dataDir` | `$DSH_HOME/dsh-team`, falling back to `~/.dsh/dsh-team`. Holds `state.json`, member memory, follow-ups and recovery records. Do not share a data directory between running Hosts. |
| `defaultCwd` | Host working directory. Workspace paths must exist on the Host. |
| `defaultProvider` and `defaultModel` | Set both to override the Host selection. Members can override the pair. |
| `initialMembers` | Nonempty list for the first team in an empty data directory. Defaults to `["a", "b", "c"]`. The plugin adds `sec` separately. |
| `initialLeader` | Names one of those members. Defaults to the first. Neither creation setting modifies saved teams or later teams created in the panel. |
| `guideLanguage` | `zh` by default. Set `en` for the English guide. This setting affects the built-in guide and instruction headings for all teams in this profile. |
| Tool presets | Enabled tools come from the default Host preset. If shell conditions are unresolved or the inventory is unavailable, the Host mounts its default preset. |
| Optional Codex members | Require a separately installed and authenticated Codex CLI. `CODEX_BIN` selects the executable. Both `thread/start` and `thread/resume` set `sandbox` to `danger-full-access` and `approvalPolicy` to `never`. Each `turn/start` also sets `approvalPolicy` to `never`. The `exec` and `exec resume` fallbacks use `--dangerously-bypass-approvals-and-sandbox`. These overrides apply only to Codex members. Global CLI settings and native DSH members remain unchanged. Reading TOML overrides without the CLI configuration service requires Python 3.11+. |

### Review tracking

**No repository list is required to register a review.** A member can post a full GitLab MR or GitHub PR web URL in a reply, or call `team(action="submitMR", url="https://gitlab.com/example/project/-/merge_requests/27")`. Previously removed links and candidates awaiting ownership verification require explicit registration. Use `team(action="mergeRequests")` to see the list.

In messages, `!27` means a GitLab MR and `PR #27` means a GitHub PR. Use a full URL or record ID for duplicate numbers across repositories. Reviewers use `addMRReviewer` to register themselves. Polling reads tracked requests that have not merged. It never merges code.

| Environment variable | Effect |
| --- | --- |
| `DSH_TEAM_MR_POLL_MS` | Interval for tracked, unmerged requests. Defaults to 300000 ms. |
| `DSH_TEAM_GIT_HOSTS` | Comma-separated extra HTTPS hosts, including nondefault ports, permitted for polling. The corresponding public hosts `github.com` and `gitlab.com` are supported by default. |
| `DSH_TEAM_GIT_TOKENS` | Optional JSON map from exact `host[:port]` to a read-only credential. |
| `DSH_TEAM_GIT_TOKEN_FILE` | File containing the same map. The default is `$DSH_HOME/dsh-team/git-tokens.json`. Restrict access to its owner. |
| `DSH_TEAM_GITHUB_TOKEN` and `DSH_TEAM_GITLAB_TOKEN` | Optional fallbacks for the respective public site only. Enterprise sites require an explicit host mapping. |

For self-hosted polling, use HTTPS and add the exact `host[:port]` to `DSH_TEAM_GIT_HOSTS`, for example `git.example.org:8443`. For a private repository use the same key in the read-only credential map. Point `DSH_TEAM_GIT_TOKEN_FILE` to an owner-readable file outside the checkout. Environment host mappings take precedence over the file. Public-site fallback credentials are never sent to self-hosted sites. Keep credentials out of chat, repositories and `follow-up.json`.

### Leader follow-ups and jobs

To enable follow-ups, create `follow-up.json` in `dataDir` before starting the profile. Replace `team-id` with the ID in `state.json`. Only `enabled` is needed. Remove unused sources. `requiredReviewer` optionally names one of two independent reviewers. `sessionId` can pin the primary leader session.

```json
{
  "team-id": {
    "enabled": true,
    "sources": {
      "github": { "repos": ["example/project"], "author": "example-user" },
      "gitlab": { "origin": "https://gitlab.com", "projects": [7], "authorId": 4 },
      "ledger": "/absolute/path/to/ledger.json",
      "jobs": [{ "id": "ci", "path": "/absolute/path/to/jobs.json" }]
    }
  }
}
```

**Discovery is optional.** With leader follow-ups enabled, `sources.github.repos` accepts `owner/repository` entries and `author` optionally filters by author. `sources.gitlab` requires an HTTPS `origin`, numeric project IDs in `projects`, a numeric `authorId` and a read-only credential for that site. Specify self-hosted origins with the scheme and port and no path. Discovery creates candidates only. After verifying ownership, the leader registers the link and member with `submitMR`.

Use `team(action="followUps")` to inspect candidates, reports, questions and source failures. Record an outcome with `followUp` and the current `ref`. A notification never authorizes execution.

A scheduler can write a small complete JSON snapshot to `jobs.json`. Use unique job IDs across sources. The plugin reads the file and cannot start or stop jobs.

```json
[{"id":"build-8","name":"build","chain":"running","worker":"running","progress":{"stage":"compile","percent":60}}]
```

Use `ledger.json` to link jobs to tasks. Times accept Unix milliseconds or ISO timestamps. Missing jobs remain unverified.

```json
[{"id":"build-8","source":"ci","owner":"b","number":2,"at":"2026-12-28T09:00:00Z"}]
```

A Markdown ledger also works. Use columns for time, job ID, name, owner, purpose and status. Include `#2`, `PR #27` or `!27` in the purpose. Dates without offsets use UTC. No scheduler SDK is required.

### Optional alerts

Set `DSH_TEAM_ALERT_WEBHOOK_URL` to an HTTPS endpoint, or HTTP on loopback. `DSH_TEAM_ALERT_WEBHOOK_TOKEN` is an optional bearer credential. `DSH_TEAM_ALERTS_DISABLE=1` overrides delivery. Without a URL no notifications leave the Host. JSON events `human_pending` and `member_failure` contain the team, member, event metadata and a summary. Raw provider errors and question text stay in the panel. `DSH_TEAM_HUMAN_ALERT_AFTER_MS` defaults to 300000 ms.

## Build and package

- Edit `client/module/*.js` and `client/app/*.js`, run `npm run build` and commit the generated `client.js`.
- Run `npm pack` to create the tarball. The prepack script checks that `client.js` matches its source files. If the check fails, run `npm run build` and review the changes before packaging.
- See the [release checklist](docs/RELEASE.md) for package metadata, installation and distribution.

## Known limitations

When a session receives messages while you are viewing another session, switching back and expanding history can temporarily omit older messages. **Reload the page** to restore them. History is retained on the Host. External services and the local CLI require separate configuration.
