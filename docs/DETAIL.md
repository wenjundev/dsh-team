# Team

Open **Team** in the DSH Web sidebar. Start with the default team or add a team in a local workspace. Pick a provider and model from the Host, invite a member to a session, then send `@name` a message. Each participant has a separate context in each team session.

- Use threads for side discussions. Pin documents and save messages to the notepad.
- Assign tasks, inspect progress and bring finished work to the board for confirmation.
- Track GitHub pull requests and GitLab merge requests, their authors, reviewers and linked tasks.
- Review pending questions and approvals. Inspect running jobs and open a terminal in the workspace.

The plugin stores its state under `$DSH_HOME/dsh-team` by default. Only use a trusted Web profile. Terminal access runs with the Host account. Webhook delivery and external job discovery require operator configuration.

The Team API requires an authenticated Host owner. On a Linux Host with `/proc/self/fd`, choose **Add document** in the notepad to open HTML or Markdown from the session workspace. The built-in reader supports copying links, separate windows and new tabs.

New teams include an independent `sec` reviewer with an automatically pre-created tool-free member native Session, and upgraded teams create one on startup. Approval requests run directly inside `sec`'s native Session while ordinary team chat and tasks stay excluded; historical `session-team-review-*` records remain viewable from **sec → Progress**.

**Enable Codex members only in a trusted, isolated environment.** They can execute commands with the Host account's permissions without the Codex sandbox or interactive approval, including after resuming a thread.
