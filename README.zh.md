# DSH Team

[English](README.md) · [插件详情](docs/DETAIL.zh.md) · [变更记录](CHANGELOG.md)

DSH Team 在 DSH Web 中提供团队会话、任务看板、工作区和代码评审。原生成员按团队会话和话题分别保留对话上下文。

> **仅在可信的隔离环境中启用 Codex 成员。** Codex 命令以 Host 账号的权限运行，跳过 Codex 沙箱和交互式审批。工作区只指定启动目录，无法限制文件访问范围。建议使用独立账号，仅授予任务所需的文件、网络和凭证访问权限。

## 在独立的 Web profile 中安装

使用 DSH Web `0.4.0-rc.1`、Node.js `^24.22.3 || >=26.13.1` 和 pnpm。插件使用 Node.js 内置模块和 DSH Web 提供的 React，无需另装 npm 运行时依赖。

在新开的终端进入代码仓库，执行以下命令。它们会创建一个空的 `DSH_HOME`，使新 profile 和团队数据与日常环境分开。DSH 输出的 Web 地址可能包含访问凭证，请勿转发。

```sh
repo="$PWD"
export DSH_HOME="$(mktemp -d)"
dsh --profile team-demo --from-default-profile web --dump-config > /dev/null
dsh plugin --profile team-demo add "$repo"
dsh --profile team-demo --dump-config > /dev/null
dsh --profile team-demo --host 127.0.0.1 --port 0 --no-open
```

也可以先在仓库中运行 `npm pack`，再用 `dsh plugin --profile team-demo add "$repo/dsh-team-3.55.0.tgz"` 安装生成的压缩包。卸载时运行 `dsh plugin --profile team-demo remove dsh-team`，团队数据仍会保留。初始化时请使用新的 profile 名称，因为 `--from-default-profile` 可能会重置同名 profile。

## 开始协作

1. 在侧栏打开“团队”。按默认配置，首次启动会创建团队 `team`、会话 `main` 和成员 `a`、`b`、`c`。`a` 是负责人，`sec` 是独立的团队审批成员。在团队设置中添加所需工作区。
2. 先在 DSH 中配置模型，再为成员选择服务商、模型和推理强度。插件通过 `llm.listProviders()` 和 `llm.listModels()` 查看模型目录，并结合会话报错和重试情况显示状态。目录里有该模型并不代表实际推理已成功。
3. 输入 `@b 检查这次改动`，或选择多名接收人。输入 `@b /new …` 可开启新上下文。成员会读取全局及工作区的 `AGENTS.md`、插件内置团队说明和成员记忆。在会话列表中可以归档和恢复会话。
4. 在任务看板中创建任务、指定负责人和协作者。消息中用“任务 #2”引用任务。检查任务进展、结果和历史后，由用户确认完成。
5. 在记事板中保存消息和文档链接，查看后台作业，或在工作区内打开终端。

原生成员可以使用 `team(action="members")`、`team(action="tasks", status="all")`、`team(action="ask", member="b", message="检查任务 #2")` 和 `team(action="mergeRequests")`。异步委派 `wait=false` 需要启用负责人跟进。返回 `pending` 表示仍需等待答复。

## 团队会话和原生 Session

团队聊天记录供用户在面板中查看。成员收到的是投递给自己的消息，以及相关任务、话题根消息和选取的记忆等上下文。面板中能看到一条消息，不代表每名成员的模型都收到过它。

假设小林和小周都参加了“开发”和“评审”两个团队会话。下表用 S1 至 S4 代表四个不同的 DSH 原生 Session ID。

| 团队会话的主对话 | 小林 | 小周 |
| --- | --- | --- |
| 开发 | 首次收到消息创建 S1，之后复用 S1 | 首次收到消息创建 S2，之后复用 S2 |
| 评审 | 首次收到消息创建 S3，之后复用 S3 | 首次收到消息创建 S4，之后复用 S4 |

- **创建和复用**。仅加入团队会话不会创建原生 Session。切回“开发”再发给小林时，只要原映射仍有效，就继续使用 S1。成员改名不会改变 ID。分配依据是团队、会话、成员及话题的 ID。
- **话题**。每名成员在每个话题首次接收消息时会另外创建原生 Session，后续在该话题中复用。根消息会作为上下文传入，主对话的完整历史不会被复制。任务看板维护另用内部 Session。
- **重置**。向小林发送 `/new` 加正文，会归档小林在当前团队会话的主对话及所有话题的旧原生 Session。新的投递按需创建新上下文。其他成员、其他团队会话、聊天记录和记忆文件仍保留。
- **共享范围**。团队会话分别保存消息、话题、参与者、协调者和工作区选择。同一成员在同一团队会话内共享会话记忆，包括各话题。成员经验可在同一团队内跨会话复用。任务板、记事板、评审跟踪和工作区列表属于团队。两个会话若指向同一目录，文件也会共享。切换会话的工作目录不会清空原生 Session 的对话。
- **其他运行方式**。Codex 成员在对应位置使用 Codex thread，只有工作目录相同且原 thread 可恢复时才复用。`/new` 会重置该成员在当前团队会话中的主对话及所有话题映射。`sec` 为每次进入模型审核的请求新建一个独立的 DSH 原生 Session。它不复用普通成员的主对话、话题或历史审批。

## 搜索、复制和发送

- 在“搜索团队会话”中输入关键词。默认搜索本团队各个未归档会话最近 120 条消息。点击“搜索更多”还会检索当前会话的完整消息和话题记录。选择成员后可以留空关键词，只浏览对应的团队消息。
- 启用“含原生会话”需要 Host 的原生全文索引和非空关键词。结果用“原生”标注，可能包含工具调用和输出。选中成员会限定其名下的原生 Session。只选择“我”时，原生结果按提示字段筛选，可能包括代发的输入。点击结果会打开对应的原生 Session，必要时仅解除该条记录的归档，不改动当前主会话的指向。
- 选中聊天正文并复制时，标题、列表、表格、引用和完整链接等会保留 Markdown 格式。在同一段行内代码或代码块内选择时，只复制选中的原文。
- 待发送气泡出现后，输入框会先清空。插件确认消息已保存后才清除本地草稿。保存失败时，成员可能已收到消息，草稿会保留。请核对会话后再决定是否重新发送。

## 对话框语法

下面的示例假设团队中有 Oak 和 Pine。输入半角 `@` 后，按 ↑、↓ 选择，按 Tab 或 Enter 补全，按 Esc 关闭候选。没有候选时按 Enter 发送，Shift+Enter 换行。光标在开头或末尾时，↑、↓ 可浏览当前会话或话题的已发消息。

| 输入或操作 | 效果 |
|---|---|
| 直接输入正文 | 发给输入框下方选中的成员。自动选择顺序为参与会话的团队负责人、会话协调者、首位可选参与者。明确点名优先。 |
| `@Oak 检查结果` | 不区分大小写。若 Oak 属于团队但尚未参加当前会话，发送时会将其加入。 |
| `@Oak @Pine 检查结果` | 两人分别收到相同的正文。连续点名之间只留空白，逗号会被当成正文。 |
| `@Oak 检查输入 @Pine 检查输出` | 每人收到自己的段落。请把要求放在名字后面，成功分段时会丢弃首个名字之前的文字。 |
| `@all 请汇报进展` | 整条发送给本会话中除审批成员外的参与者。与其他名字混用也按广播处理。 |
| `\@Oak`、`＠Oak` | 避免触发点名。反斜杠会保留在发送文本中。引号、Markdown 引用、行内代码和代码块均不能阻止点名。 |
| `@/tmp/`、`@//src/` | 分别从绝对路径、当前会话工作区补全。选目录继续浏览，选文件插入带 `@` 的绝对路径文本，不会上传文件。 |
| `/task 检查结果` | 开头的 `/task` 直接创建一条待办，不发送聊天消息。第一行是标题，后续行是描述。此时点名及 `/new` 仅为文本。 |
| `@Oak /task 检查结果` | 作为聊天消息投给 Oak，表达建项要求，是否建项取决于成员的工具调用。 |
| `@Oak /new 重新分析` | 用新上下文发送。目标成员在该团队会话的主对话及所有话题上下文都会重置，原生旧会话归档，团队消息保留。 |
| `#7`、`任务 7`、`task #7` | 引用现有任务。仅团队负责人、该任务的负责人和协作者会收到附加的任务资料。 |
| `PR #7`、`!7` | 分别引用 GitHub PR、GitLab MR。编号本身不登记新记录。 |
| `[说明](html-viewer?path=docs%2FAGENTS.zh.md)` | 打开来源会话工作区内的文档。路径按 URL 查询参数编码。普通 Markdown 链接、引用和复选框属于显示格式。 |
| 消息旁的 ↳ | 开启或进入话题，回复会带上根消息。收件人仍按点名、手选、团队负责人、协调者、首位可选参与者的顺序确定，不自动选话题作者。 |

点名须与前后文字分隔，例如用空白或中文逗号、冒号。英文句点也算边界。成员当前名优先，其次是无歧义的有效曾用名。曾用名冲突会阻止发送。未识别的名字及 `@user` 不指定收件人，没有其他有效点名时仍按默认收件人发送。若要举例，请对每个名字分别转义。

`/task` 和 `/new` 不区分大小写。命令与后续内容之间用空格或 Tab，直接换行不匹配。`/new` 可放在开头、正文中的独立位置或末尾，单独输入 `/new` 不会发送。分段发送时，段内的 `/new` 只作用于对应段。如果只在点名之前写一次，则作用于所有段。停止和恢复使用界面按钮，`/stop`、`/resume` 和 `/thread` 在团队对话框中都是普通文本。

成员回复中的点名会把整条回复转给本会话中已参加的其他成员，同一成员只转一次，不自动加人，`@all` 不触发转发。原生工具 `team(action="ask", member="Pine", message="检查结果")` 明确指定接收者，不会再次解析正文中的分段或指令。任务负责人在任务所属会话中单独回复“任务 7 完成”可提交审核，仍需用户确认完成。

## 自定义成员和负责人

1. 在左侧打开团队列表，点击“新建团队”。填写团队名，在“初始成员（可选）”中输入 `小林，小周，小陈`。也可用英文逗号或顿号分隔。
2. 将“团队负责人”设为“小周”，点击“创建”。三名普通成员会加入 `main`，小周同时担任新会话的协调者。若不指定负责人，默认选择名单中的第一人。若留空成员名单，之后添加的首位普通成员会成为负责人。
3. 要改名，将鼠标移到小周的成员行，点击“编辑成员资料”。把“名字”改为“小梅”并点击“保存”。再发送 `@小梅 检查资料`。改名会保留成员 ID、已指派的任务、会话和记忆。
4. 要换任负责人，打开小陈的“编辑成员资料”，点击“设为团队负责人”。已有会话的协调者保持不变。未点名且未手选收件人时，如果负责人在当前会话中，消息默认发给负责人。

成员名忽略大小写，必须唯一，长度为 1 至 80 个字符，不能含 `@` 或控制字符。`all` 和 `user` 是保留名，`sec` 和 `security` 专用于审批成员。审批成员不能担任团队负责人，也不能通过改名在普通成员和审批成员之间转换。创建时若名单或负责人无效，插件会拒绝创建并保留原团队。

点名和 `team(action="ask", member="小梅", message="检查资料")` 都优先匹配现名。若其他成员开始使用“小周”，`@小周` 只会发给现名为小周的成员。只有旧名仍有记录且唯一时，才会匹配旧名。旧名有歧义时，请改用现名。网页会保留未发送的草稿。

## 团队说明

- **全局规则**来自 `$DSH_HOME/AGENTS.md`。未设置 `DSH_HOME` 时，路径为 `~/.dsh/AGENTS.md`。请在自己的文件中维护个人约定。
- **工作区规则**来自当前会话工作区的 `AGENTS.md`。原生成员按全局、工作区、内置说明的顺序读取。审批成员读取请求所属会话的规则。Codex 通过 `developer_instructions` 接收全局和内置说明，由 CLI 自行读取项目的 `AGENTS.override.md` 或 `AGENTS.md`。
- **内置说明**默认使用[中文模板](docs/AGENTS.zh.md)。如需[英文模板](docs/AGENTS.md)，在下方插件配置中设置 `guideLanguage: en`。每次只注入所选模板，段落标题使用相同语言。用户明确指令和自己的说明文件优先，原文不翻译、不改写。要调整随包提供的规则，请编辑对应模板并重新打包。

## 记忆和经验

插件会自动记录工作结果。要把这些记录提炼为可复用的方法，请由成员或用户整理。每名成员的文件都位于 `<dataDir>/teams/<teamId>/members/<memberId>/`。

- 原生或 Codex 成员完成回合后，插件将任务和回答摘录写入 `sessions/<sessionId>/memory.md`，跳过问候、过短回答和近期重复结果。较早的条目会随文件增长转入同目录的 `memory-archive.md`。
- 任务转为 `done` 时，如果有负责人且结果非空，插件将任务标题和结果写入该负责人的 `skills.md`。同一成员在同一团队的不同会话中共享这份经验。开始新上下文时只选取近期和相关条目。
- 原生成员可用 `team(action="remember", kind="skills", note="导出前先核对记录数")` 保存提炼后的经验，用 `team(action="recall", kind="both", query="导出")` 检索记忆和经验。Codex 成员没有 `team` 工具，可以在回复中给出结论，交由原生成员记录。

保存前先按关键词检索，核对环境、版本、证据和适用范围。`recall` 只查当前成员，搜索会话记忆时也包括其归档。`remember` 只追加条目，修订时注明日期及替代关系。未核实的事项留在任务记录中。

插件不会自动改写全局或工作区的 `AGENTS.md`，也不会自动读取或维护个人的 `$DSH_HOME/experience/` 目录。

## 审批流程

每个新团队自动创建 `sec`；新团队和升级后的已有团队在配置好可用原生模型后，都会自动为 `sec` 预建持久的无工具成员原生 Session，无需手动 `@sec`。`sec` 的原生 Session 管理（打开、切换模型、重置、归档与恢复）与其他成员一致，但 `sec` 不会成为负责人，也不接收普通团队聊天、成员 `team ask` 消息或任务指派。若已有团队尚未添加审批成员，可添加名为 `sec` 或 `security` 的原生成员并选择可用模型。名称忽略大小写。移除审批成员后，后续请求直接交给用户。保留一个审批成员即可。

先用完成任务所需的最小权限。普通目录查看、文件检索和工作区编辑先用默认权限，不要习惯性申请 `danger-full-access`。单独填写 `justification` 却没有配套的 `sandbox_permissions` 会在执行前校验失败。先纠正参数，在原授权和默认权限下重试普通读取。真正遇到限制时，先核对授权和影响，说明目标、受限原因和副作用，按工具规定只申请本次所需的权限。不要借参数修正绕过实际拒绝。

普通成员会继续使用自己的对话。`sec` 收到 DSH 路由给团队的 `approval/request` 后，插件先检查审批身份、模型和材料。优先使用审批成员配置的原生模型，缺少完整选择时尝试 Host 默认模型。没有审批成员、审批自身操作或无法安全提供材料时，请求直接交给用户。

每次可审核的请求都会按序在 `sec` 的成员原生 Session 中以无工具回合执行，审批请求与核验后的结论直接写入 `sec` 对话，不再为新审批新建独立的 `session-team-review-*` 会话。输入包括固定审批策略、全局和请求工作区规则、所选团队模板、审批成员提示和本次请求的必要信息。用户规则优先于内置模板。审批不读取团队聊天历史或成员记忆，历史决定也不能替代本次授权。审批模型无法自行补查证据，请由申请成员先说明依据、操作范围和影响。

插件按原生会话、调用 ID 和工具匹配事件，从简单命令和文件操作中提取有限的范围、操作类型和可能影响。路径只做文本判断，不解析符号链接或读取文件内容。复杂命令、可能覆盖文件的整文件写入和无法核实范围的操作，不能仅凭申请理由获准。已授权且可确认无副作用的普通读取无需仅因位于工作区外就转人工。登记为其他工作区也不会授予写入权限。跨工作区写入须独立判断。

插件只接受与原请求、当前回合、原生 Session 和输入消息匹配的完整结论。确认记录写入 `sec` 的原生 Session 后，允许仅对本次操作生效，明确拒绝会终止操作。错误归属、额外输入、工具调用、异常输出、写入失败或两分钟超时都不能产生授权。需要人工决定时，迟到回复不会覆盖用户选择。原始请求取消后，待办一并取消。

**查看审核经过**。可直接从成员列表、“进展”或“会话”打开 `sec` 的原生 Session 查看审批对话，也可以在“进展”的审计条目上点击“打开审批 Session”。旧版本产生的历史 `session-team-review-*` 会话和审计记录均完整保留，可继续通过“进展”打开查看。普通聊天无法发给 `sec` 或给出有效审批；查看、手动发言或重新打开旧 Session 都不能授权新操作。内置搜索不会把审批 Session 当成成员的普通聊天。

审批卡会区分审核前保护、模型主动转交和审核未能确定结果。没有进入原生审核的请求以及旧版只有摘要的记录不会补造 Session。异常中断的 Session 可能只有输入或错误状态。插件只保留核验所需的模型结论，不展示内部推理或自由文本理由。

决定记录保存在 `<dataDir>/approval-audit.jsonl`。`/team/api/state` 的 `teams[].approvalReviewerId` 为 `null` 表示没有配置审批成员。

| 审计字段 | 含义 |
| --- | --- |
| `reviewStage` | `precheck` 表示模型审核开始前，`review` 表示已进入审核。已建立的原生记录通过 `reviewSessionId` 关联。 |
| `decision` | `auto_allow` 表示单次允许，`auto_reject` 表示拒绝，`escalated` 表示移交用户。人工决定另记。 |
| `reviewCode` | `model_escalated` 表示模型明确请求人工判断。`invalid_json`、`invalid_response`、`incomplete_response` 分别表示解析失败、结构或事件异常、响应未正常结束。 |
| 其他转交原因 | `missing_evidence`、`uncertain_operation`、`unsafe_context`、`context_changed` 表示缺少匹配、影响不确定、无法安全提供材料或上下文已变化。`reviewer_unavailable`、`reviewer_error`、`review_timeout` 分别表示不可用、调用出错或超时。 |
| 无独立审核或旧记录 | `escalated_no_reviewer` 包括 `no_reviewer` 和 `self_review`。历史记录没有明确原因码时，“进展”显示 `unclassified`，无法据此确认模型主动转交。 |

**权限边界**。请保留需要审批的 DSH 权限策略。仅有传给插件的审批请求会经过 `sec`。在 `danger-full-access` 下，已放行的操作直接执行。仍需审批的请求会被 `never` 策略直接拒绝，团队收不到这些请求。独立的 Codex CLI 和工作区终端也不经过此流程。团队 API 仅允许认证后的 Host 所有者访问。终端以 Host 账号运行，请限制 Web profile 和数据目录的访问权限。

## 内嵌文档阅读器

在原会话的记事板中选择“添加文档”，输入当前工作区内的 HTML 或 Markdown 路径并保存。也可以在消息或记事中写入 `html-viewer?path=reports%2Fweekly.md&theme=auto&outline=0#summary`。文件名请按 URL 查询参数编码。`theme` 可选 `light`、`dark` 或 `auto`，`outline=0` 隐藏目录。

点击记事板链接即可阅读，支持独立窗口、在新标签页打开和复制链接。保存时使用相对引用，复制和打开时使用当前站点及挂载前缀，并保留来源团队、会话、查询参数和锚点。旧链接在来源会话中打开时自动补充会话信息。普通外链保持原样。无需单独安装 viewer，请避免其他插件同时注册 `/html-viewer`。

内嵌阅读器仅支持可访问 `/proc/self/fd` 的 Linux Host，其他平台会拒绝文档读取。只有通过认证的 Host 所有者可以读取文档。直接打开的链接必须带有效的来源会话。仅支持该会话工作区内不超过 16 MiB 的常规 `.html`、`.htm`、`.md` 和 `.markdown` 文件。禁止跨目录访问和指向工作区外的符号链接。Markdown 由内置的 Marked 渲染。文档始终在隔离的 iframe 中显示，可以运行内联脚本，无法访问 Host 页面和存储，也不能加载远程资源或发起 fetch 请求。请将图片等资源内嵌在文档中。

## 工作区终端

按 `Ctrl+T` 或 `⌘T` 打开或恢复终端。在团队页面中，终端会在工作区抽屉内打开。在原生 Session 中，终端会以浮层显示。终端已打开时，再按一次快捷键可新建页签。选中文字即可复制。按 `Esc` 收起终端后，shell 会继续运行。在空提示符下输入 `exit` 或按 `Ctrl+D` 可结束当前页签，其他页签继续运行。

## 配置

组合包通过 `cordis.patch.yml` 插入 `team` 条目。可以在 **profile 目录**的 `cordis.patch.yml` 中覆盖该条目。后加载的 patch 会替换整个 `config` 对象，请一次写入所需的配置项。

```yaml
- id: team
  config:
    dataDir: /absolute/path/to/team-data
    defaultCwd: /absolute/path/to/workspace
    defaultProvider: my-provider
    defaultModel: my-model
    initialMembers: ["小林", "小周", "小陈"]
    initialLeader: "小周"
    guideLanguage: zh
```

| 配置项 | 默认值和行为 |
| --- | --- |
| `dataDir` | 默认为 `$DSH_HOME/dsh-team`。未设置 `DSH_HOME` 时使用 `~/.dsh/dsh-team`。目录包含 `state.json`、成员记忆、跟进及恢复记录。多个运行中的 Host 应使用不同目录。 |
| `defaultCwd` | 默认为 Host 工作目录。工作区路径必须在 Host 上存在。 |
| `defaultProvider` 和 `defaultModel` | 两项同时填写时覆盖 Host 默认选择。每个成员可单独设置。 |
| `initialMembers` | 仅在空数据目录中创建首个团队时使用。须提供非空名单，默认为 `["a", "b", "c"]`。插件另行添加 `sec`。 |
| `initialLeader` | 必须是名单中的成员，默认选择第一人。这两项初始配置不会改写已有团队，也不影响以后在界面中新建的团队。 |
| `guideLanguage` | 默认值为 `zh`。设为 `en` 时使用英文。该选项控制当前 profile 下所有团队的内置模板和说明标题。 |
| 工具预设 | 按当前 Host 默认 preset 中已启用的工具构建。若 Host 尚未求值 shell 的启用条件，或无法读取工具清单，则直接挂载 Host 的默认 preset。 |
| 可选 Codex 成员 | 需要单独安装并登录 Codex CLI，可用 `CODEX_BIN` 指定程序。`thread/start` 和 `thread/resume` 均将 `sandbox` 设为 `danger-full-access`，将 `approvalPolicy` 设为 `never`。每次 `turn/start` 也将 `approvalPolicy` 设为 `never`。备用路径 `exec` 和 `exec resume` 均使用 `--dangerously-bypass-approvals-and-sandbox`。以上设置仅影响 Codex 成员，全局 CLI 配置和 DSH 原生成员保持不变。若 CLI 无法提供配置，读取本地 TOML 覆盖项需要 Python 3.11 或以上版本。 |

### 代码评审

**登记 MR 或 PR 无需预设仓库。** 成员在回复中提供完整的 GitLab MR 或 GitHub PR 网页链接，即可登记。也可以使用 `team(action="submitMR", url="https://gitlab.com/example/project/-/merge_requests/27")`。已移除或等待核实归属的候选条目需要明确登记。通过 `team(action="mergeRequests")` 查看列表。

消息中 `!27` 表示 GitLab MR，`PR #27` 表示 GitHub PR。同一平台的多个仓库重号时，请使用完整 URL 或记录 ID。评审人通过 `addMRReviewer` 登记自己。状态轮询只查询已登记且尚未合并的条目，不执行合并。

| 环境变量 | 用途 |
| --- | --- |
| `DSH_TEAM_MR_POLL_MS` | 未合并条目的轮询间隔，默认 300000 毫秒。 |
| `DSH_TEAM_GIT_HOSTS` | 除对应平台的 `github.com` 和 `gitlab.com` 外，允许轮询的 HTTPS 站点。多个站点用英文逗号分隔，使用非默认端口时需要写明端口。 |
| `DSH_TEAM_GIT_TOKENS` | 可选的 JSON 映射，键为精确的 `host[:port]`，值为只读凭证。 |
| `DSH_TEAM_GIT_TOKEN_FILE` | 与上一项结构相同的文件，默认为 `$DSH_HOME/dsh-team/git-tokens.json`。请只允许文件所有者读取。 |
| `DSH_TEAM_GITHUB_TOKEN` 和 `DSH_TEAM_GITLAB_TOKEN` | 对应公共站点的备用凭证。自建站点只使用显式配置的主机映射。 |

自建站点的状态轮询要求 HTTPS，并将精确的 `host[:port]` 加入 `DSH_TEAM_GIT_HOSTS`，例如 `git.example.org:8443`。访问私有仓库时，使用同一个主机和端口作为只读凭证映射的键。建议通过 `DSH_TEAM_GIT_TOKEN_FILE` 指向仅账号所有者可读的文件。优先使用环境变量中的主机映射，其次使用文件。公共站点的备用凭证不会发送到自建站点。请勿把凭证写入团队会话、仓库或 `follow-up.json`。

### 负责人跟进与作业观察

在启动独立 profile 前，在 `dataDir` 下创建 `follow-up.json`。将 `team-id` 替换为 `state.json` 中的实际团队 ID。只需设置 `enabled` 即可开启跟进。外部来源按需配置。`requiredReviewer` 可指定两名评审中的一人，`sessionId` 可指定负责人接收团队跟进事项的主会话。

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

**自动发现是可选功能。** 启用负责人跟进后，`sources.github.repos` 接受 `owner/repository` 列表，`author` 可限制作者。`sources.gitlab` 需要 HTTPS `origin`、数字项目 ID 列表 `projects`、数字作者 ID `authorId` 及对应站点的只读凭证。自建站点的 `origin` 应包含协议和端口，不添加路径。自动发现只生成候选，负责人核实归属后通过 `submitMR` 指定成员和链接进行登记。

负责人用 `team(action="followUps")` 查看候选、回报、问询和来源故障，再用 `followUp` 和当前 `ref` 记录处理结果。监控事件不能作为执行授权。

调度系统可以定期写出小型完整快照 `jobs.json`。不同来源的作业 ID 需要保持唯一。插件只读取快照，不启动或停止作业。

```json
[{"id":"build-8","name":"build","chain":"running","worker":"running","progress":{"stage":"compile","percent":60}}]
```

用 `ledger.json` 关联作业与任务。时间可使用 Unix 毫秒时间戳或 ISO 日期时间。快照中缺失的作业标为待核实。

```json
[{"id":"build-8","source":"ci","owner":"b","number":2,"at":"2026-12-28T09:00:00Z"}]
```

也可以使用 Markdown 表格，依次填写时间、作业 ID、名称、负责人、用途和状态。用途列可写 `#2`、`PR #27` 或 `!27`。未注明时区的表格时间按 UTC 解析。无需安装调度系统的 SDK。

### 可选告警

用 `DSH_TEAM_ALERT_WEBHOOK_URL` 指定 HTTPS 接收地址，也可使用回环地址上的 HTTP 服务。`DSH_TEAM_ALERT_WEBHOOK_TOKEN` 可提供 Bearer 凭证。`DSH_TEAM_ALERTS_DISABLE=1` 会禁止发送。未配置地址时不会向外发送通知。`human_pending` 和 `member_failure` 事件以 JSON 发送团队、成员、事件信息及摘要。原始错误和问询内容保留在面板中。`DSH_TEAM_HUMAN_ALERT_AFTER_MS` 默认为 300000 毫秒。

## 构建和打包

- 修改 `client/module/*.js` 或 `client/app/*.js` 后，执行 `npm run build`，将生成的 `client.js` 一起提交。
- 运行 `npm pack` 生成安装包。打包前会自动检查 `client.js` 与源文件是否一致。如果不一致，请先执行 `npm run build`，核对差异后再打包。
- 包元数据、安装和分发步骤见[发布清单](docs/RELEASE.md)。

## 已知限制

切换到其他会话期间，如果原会话收到新消息，切回原会话并展开历史时可能漏显示部分旧消息。**刷新页面即可恢复**，Host 中的消息仍然保留。外部服务和本地 CLI 需要另行配置。
