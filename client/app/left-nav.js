      // ---- left column: team switcher and collapsible sections ----
      //
      // TeamPage re-renders on every snapshot. The left column therefore keeps
      // its own UI state (collapsed sections, heights, drag, filters) and its
      // heavy rows are memoized components fed by primitive props plus one
      // stable handler object, so a snapshot only re-renders rows that changed.

      const LEFT_WEIGHTS = { sessions: 16, pending: 22, members: 42, tasks: 28, mrs: 14 }
      const LEFT_SECTION_KEYS = Object.keys(LEFT_WEIGHTS)
      const LEFT_MIN_BODY = 56
      const LEFT_SHARES_KEY = 'dsh-team:left-shares-v1'
      const LEFT_COLLAPSED_KEY = 'dsh-team:left-collapsed-v2'
      /** Codex members have no DSH model route; the row shows a stable Codex label. */
      const isCodexMember = (member) => member?.backend === 'codex' || String(member?.provider ?? '').trim().toLowerCase() === 'codex'
      const LEFT_TASK_GROUPS = ['doing', 'review', 'todo', 'blocked']
      const TASK_ORDER_PREFIX = 'dsh-team:task-order:'

      /**
       * Manual order of the sidebar's task rows, kept per status because a drag
       * both reorders and (across groups) changes status. It is a reading
       * preference of this browser, so localStorage rather than team data.
       */
      function readTaskOrder(teamId) {
        try {
          const saved = JSON.parse(localStorage.getItem(TASK_ORDER_PREFIX + String(teamId)) ?? '{}')
          const order = {}
          for (const status of TASK_STATUSES) {
            const list = Array.isArray(saved?.[status]) ? saved[status].filter((id) => typeof id === 'string') : []
            if (list.length > 0) order[status] = list
          }
          return order
        } catch {
          return {}
        }
      }

      /** Saved ids first; tasks created after the last drag keep their server order at the end. */
      function applyTaskOrder(list, ids) {
        if (ids === undefined || ids.length === 0) return list
        const rank = new Map(ids.map((id, index) => [id, index]))
        return list
          .map((task, index) => ({ task, index }))
          .sort((left, right) => (rank.get(left.task.id) ?? Infinity) - (rank.get(right.task.id) ?? Infinity) || left.index - right.index)
          .map(({ task }) => task)
      }

      function orderedTaskGroup(tasks, status, order) {
        const list = tasks.filter((task) => task.status === status)
        // Completed tasks use reverse server order, including new unranked rows.
        if (status === 'done') return applyTaskOrder(list, order[status]?.slice().reverse()).reverse()
        return applyTaskOrder(list, order[status])
      }

      const navStyles = {
        head: { position: 'relative', display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px 6px 10px', borderBottom: `1px solid ${T.border}`, flexShrink: 0, background: T.sidebar, height: 48, boxSizing: 'border-box' },
        switcher: { flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, border: 0, background: 'transparent', color: T.text, padding: '4px 6px', borderRadius: 6, cursor: 'pointer', font: 'inherit', textAlign: 'left' },
        teamMark: { width: 26, height: 26, borderRadius: 6, background: T.brand, color: T.onBrand, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, flexShrink: 0 },
        teamText: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' },
        teamName: { fontSize: 14, fontWeight: 700, lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        teamMeta: { fontSize: 11, color: T.faint, lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        caret: { fontSize: 11, color: T.faint, flexShrink: 0 },
        menu: { position: 'absolute', top: 'calc(100% - 2px)', left: 8, right: 8, zIndex: 60, background: T.bg, border: `1px solid ${T.borderStrong}`, borderRadius: 10, boxShadow: '0 12px 32px rgba(0,0,0,0.22)', padding: 4, maxHeight: '60vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1 },
        menuLabel: { fontSize: 11, color: T.faint, padding: '4px 8px 2px', fontWeight: 600 },
        menuItem: { display: 'flex', alignItems: 'center', gap: 8, width: '100%', boxSizing: 'border-box', minHeight: 30, padding: '5px 8px', borderRadius: 6, border: 0, background: 'transparent', color: T.text, fontSize: 12, cursor: 'pointer', textAlign: 'left', font: 'inherit' },
        menuItemOn: { background: T.layer2, fontWeight: 650 },
        menuDivider: { height: 1, background: T.border, margin: '4px 2px' },
        menuForm: { display: 'flex', gap: 6, padding: '4px 6px' },
        body: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflowY: 'hidden', overflowX: 'hidden' },
        section: { position: 'relative', flex: '0 0 auto', minHeight: 0 },
        sectionHead: { display: 'flex', alignItems: 'center', gap: 6, height: 32, maxHeight: 'var(--left-head-limit)', overflow: 'hidden', boxSizing: 'border-box', padding: '0 6px 0 8px', fontSize: 12, fontWeight: 650, color: T.muted, cursor: 'pointer', userSelect: 'none', borderTop: `1px solid ${T.border}` },
        sectionHeadFirst: { borderTop: 0 },
        sectionTitle: { color: T.text, whiteSpace: 'nowrap' },
        chevron: { width: 12, fontSize: 12, color: T.faint, flexShrink: 0, textAlign: 'center' },
        sessionSummary: { flex: 1, minWidth: 0, color: T.faint, fontWeight: 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        count: { fontSize: 10, fontWeight: 650, color: T.muted, background: T.layer2, borderRadius: 999, padding: '0 6px', lineHeight: '16px', flexShrink: 0 },
        countAlert: { color: '#fff', background: T.warn },
        headAction: { border: 0, background: 'transparent', color: T.muted, borderRadius: 5, minWidth: 24, height: 24, padding: '0 5px', fontSize: 12, lineHeight: 1, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, font: 'inherit' },
        headSelect: { maxWidth: 96, height: 24, border: `1px solid ${T.border}`, borderRadius: 5, background: T.bg, color: T.muted, fontSize: 11, padding: '0 2px', cursor: 'pointer' },
        sectionBody: { overflowY: 'auto', overflowX: 'hidden', minHeight: 0, overscrollBehavior: 'contain' },
        content: { padding: '0 6px 3px', display: 'flex', flexDirection: 'column', gap: 1 },
        empty: { padding: '4px 8px', color: T.faint, fontSize: 11, lineHeight: '16px' },
        groupHead: { display: 'flex', alignItems: 'center', gap: 6, minHeight: 28, padding: '0 6px 0 24px', fontSize: 11, fontWeight: 650, color: T.faint },
        resize: { position: 'absolute', top: -4, left: 0, right: 0, height: 9, zIndex: 5, cursor: 'ns-resize', touchAction: 'none', userSelect: 'none' },
        // Member row: avatar with one status dot, name, faint role line and the
        // current task line; counters only when they are non-zero.
        member: { display: 'flex', alignItems: 'center', gap: 8, boxSizing: 'border-box', padding: '6px 6px', borderRadius: 6, cursor: 'pointer', minWidth: 0, outline: 'none', position: 'relative' },
        memberOn: { background: T.layer2 },
        drag: { color: T.faint, fontSize: 11, lineHeight: '24px', cursor: 'grab', userSelect: 'none', flexShrink: 0, width: 8, marginLeft: -2, opacity: 0.55 },
        avatarWrap: { position: 'relative', width: 26, height: 26, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
        avatar: { width: 26, height: 26, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 10, fontWeight: 700 },
        statusDot: { position: 'absolute', right: -1, bottom: -1, width: 9, height: 9, boxSizing: 'border-box', borderRadius: '50%', border: `2px solid ${T.sidebar}` },
        memberMain: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 1, minHeight: 26 },
        memberTop: { display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, minHeight: 18 },
        memberName: { flex: '0 1 auto', minWidth: 16, fontSize: 12.5, fontWeight: 600, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        memberModelLine: { display: 'flex', alignItems: 'flex-start', gap: 4, minWidth: 0, marginTop: 1 },
        memberLastActive: { flexShrink: 0, fontSize: 9, color: T.faint, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
        memberModel: { fontSize: 10.5, color: T.muted, lineHeight: 1.35, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, flex: '0 1 auto' },
        modelHealthBadge: { flexShrink: 0, alignSelf: 'flex-start', marginTop: 1, border: `1px solid ${T.border}`, borderRadius: 4, padding: '0 3px', fontSize: 9, lineHeight: '14px', fontWeight: 700, fontFamily: T.mono },
        effortBadge: { flexShrink: 0, alignSelf: 'flex-start', marginTop: 1, border: `1px solid color-mix(in srgb, ${T.blue} 40%, transparent)`, borderRadius: 4, padding: '0 3px', fontSize: 9, lineHeight: '14px', color: T.blue, whiteSpace: 'nowrap' },
        workingBadge: { flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 4, border: `1px solid color-mix(in srgb, ${T.blue} 42%, transparent)`, borderRadius: 999, padding: '0 5px', color: T.blue, background: `color-mix(in srgb, ${T.blue} 8%, transparent)`, fontSize: 9.5, lineHeight: '15px', fontWeight: 650, animation: 'mc-team-working-badge 1.6s ease-in-out infinite' },
        workingSpinner: { width: 8, height: 8, boxSizing: 'border-box', borderRadius: '50%', border: `1.5px solid color-mix(in srgb, ${T.blue} 28%, transparent)`, borderTopColor: T.blue, display: 'inline-block', animation: 'mc-team-working-spin 0.75s linear infinite' },
        memberQuickActions: { display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0 },
        memberQuickButton: { border: 0, background: 'transparent', color: T.faint, cursor: 'pointer', font: 'inherit', fontSize: 11, lineHeight: 1, padding: '1px 2px', minWidth: 16 },
        memberRole: { fontSize: 11, color: T.faint, lineHeight: 1.35, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        memberTask: { display: 'flex', alignItems: 'baseline', gap: 4, minWidth: 0, fontSize: 11, color: T.muted, lineHeight: 1.35, border: 0, background: 'transparent', padding: 0, textAlign: 'left', cursor: 'pointer', font: 'inherit' },
        memberTaskNumber: { color: T.blue, fontWeight: 700, flexShrink: 0 },
        memberTaskTitle: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        memberTasks: { display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', minWidth: 0 },
        memberTaskMore: { fontSize: 10, color: T.faint, flexShrink: 0 },
        memberSide: { display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, minHeight: 18 },
        leaderBadge: { fontSize: 10, color: T.muted, border: `1px solid ${T.border}`, borderRadius: 999, padding: '0 5px', lineHeight: '15px', flexShrink: 0 },
        runBadge: { fontSize: 10, color: T.blue, border: `1px solid color-mix(in srgb, ${T.blue} 45%, transparent)`, borderRadius: 999, padding: '0 5px', lineHeight: '15px', flexShrink: 0 },
        jobBadge: { fontSize: 10, fontFamily: 'inherit', color: '#8B6CEF', border: '1px solid color-mix(in srgb, #8B6CEF 45%, transparent)', borderRadius: 999, padding: '0 5px', lineHeight: '15px', flexShrink: 0, background: 'transparent', cursor: 'pointer', whiteSpace: 'nowrap' },
        mark: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 16, height: 16, padding: '0 4px', boxSizing: 'border-box', borderRadius: 999, color: '#fff', fontSize: 10, fontWeight: 700, lineHeight: '16px', flexShrink: 0, border: 0, font: 'inherit' },
        // Compact list rows (tasks, sessions, merge requests).
        row: { display: 'flex', alignItems: 'center', gap: 6, minHeight: 28, boxSizing: 'border-box', padding: '4px 6px', borderRadius: 6, cursor: 'pointer', fontSize: 12, minWidth: 0, outline: 'none', position: 'relative' },
        rowOn: { background: T.layer2 },
        rowMuted: { opacity: 0.62 },
        rowTitle: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: T.text },
        rowMeta: { fontSize: 11, color: T.faint, flexShrink: 0, whiteSpace: 'nowrap' },
        taskNumber: { color: T.blue, fontWeight: 700, fontSize: 11, flexShrink: 0 },
        check: { width: 20, height: 20, border: 0, background: 'transparent', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, padding: 0, margin: '0 -2px' },
        checkBox: { width: 16, height: 16, boxSizing: 'border-box', borderRadius: 4, border: `1px solid ${T.borderStrong}`, background: T.layer, color: T.faint, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, lineHeight: 1 },
        checkOn: { background: T.green, borderColor: T.green, color: '#fff' },
        foldRow: { display: 'flex', alignItems: 'center', gap: 6, minHeight: 28, padding: '0 6px', fontFamily: 'inherit', fontSize: 11, fontWeight: 650, color: T.faint, cursor: 'pointer', borderRadius: 6, border: 0, background: 'transparent', width: '100%', boxSizing: 'border-box', textAlign: 'left' },
        rowAction: { border: 0, background: 'transparent', color: T.faint, cursor: 'pointer', fontSize: 13, lineHeight: 1, padding: '0 3px', minWidth: 18, height: 20, flexShrink: 0, font: 'inherit' },
        avatarTiny: { width: 16, height: 16, borderRadius: '50%', flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 8, fontWeight: 700 },
        activeBar: { position: 'absolute', left: 0, top: 6, bottom: 6, width: 3, borderRadius: 2, background: T.blue },
        runDot: { width: 7, height: 7, borderRadius: '50%', background: T.blue, flexShrink: 0 },
        mrStatus: { fontSize: 10, color: T.green, border: `1px solid color-mix(in srgb, ${T.green} 38%, transparent)`, borderRadius: 999, padding: '0 5px', lineHeight: '15px', flexShrink: 0 },
        mrStatusMerged: { color: T.muted, borderColor: T.border, background: T.bg },
        mrTitle: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: T.text, textDecoration: 'none' },
        mrReviewers: { display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0, paddingLeft: 4, borderLeft: `1px solid ${T.border}` },
        mrReviewerAvatar: { boxShadow: `inset 0 0 0 1.5px ${T.green}` },
        // Pending approvals and questions.
        card: { border: `1px solid color-mix(in srgb, ${T.warn} 35%, ${T.border})`, background: T.bg, borderRadius: 8, padding: '7px 8px', display: 'flex', flexDirection: 'column', gap: 5, margin: '2px 0 4px' },
        cardHead: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, fontSize: 11 },
        cardMember: { fontWeight: 650, color: T.text, fontSize: 12, flexShrink: 0, maxWidth: '40%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        cardTool: { fontFamily: T.mono, fontSize: 11, color: T.warn, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        cardReason: { fontSize: 11, color: T.muted, lineHeight: 1.45, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', wordBreak: 'break-word' },
        cardActions: { display: 'flex', gap: 6, justifyContent: 'flex-end' },
        questionText: { fontSize: 12, color: T.text, lineHeight: 1.45, wordBreak: 'break-word' },
        questionDetail: { fontSize: 11, color: T.muted, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
        questionTitle: { fontSize: 11, color: T.muted, fontWeight: 650 },
        questionOptions: { display: 'flex', flexWrap: 'wrap', gap: 4 },
        questionOption: { border: `1px solid ${T.borderStrong}`, background: T.layer, color: T.text, borderRadius: 999, padding: '2px 9px', fontSize: 11, cursor: 'pointer', font: 'inherit' },
        questionOptionOn: { borderColor: T.blue, background: `color-mix(in srgb, ${T.blue} 12%, ${T.layer})`, color: T.blue },
        button: { border: `1px solid ${T.borderStrong}`, background: T.layer2, color: T.text, borderRadius: 6, padding: '0 10px', height: 26, fontSize: 12, cursor: 'pointer', font: 'inherit' },
        primary: { border: `1px solid ${T.brand}`, background: T.brand, color: T.onBrand, borderRadius: 6, padding: '0 10px', height: 26, fontSize: 12, fontWeight: 600, cursor: 'pointer', font: 'inherit' },
        danger: { border: `1px solid color-mix(in srgb, ${T.error} 55%, transparent)`, background: T.layer2, color: T.error, borderRadius: 6, padding: '0 10px', height: 26, fontSize: 12, cursor: 'pointer', font: 'inherit' },
      }

      // Inline styles cannot express hover or media queries; these rules only
      // add states on top of the inline base styles.
      const NAV_CSS = [
        '@keyframes mc-team-working-badge { 0%, 100% { opacity: 1; } 50% { opacity: .68; } }',
        '@media (prefers-reduced-motion: reduce) { .mc-team-member-working, .mc-team-member-working * { animation: none !important; } }',
        '.mc-team-left .mc-team-member:hover, .mc-team-left .mc-team-session:hover, .mc-team-left .mc-team-left-task:hover, .mc-team-left .mc-team-left-mr:hover { background: var(--dsw-alias-bg-layer-2, #f3f4f6); }',
        '.mc-team-left .mc-team-left-section-head:hover .mc-team-left-section-title { color: var(--dsw-alias-state-business-primary, #4176e6); }',
        '.mc-team-left .mc-team-left-head-action:hover, .mc-team-left .mc-team-team-switcher:hover { background: var(--dsw-alias-bg-layer-2, #f3f4f6); }',
        '.mc-team-left .mc-team-team-menu-item:hover { background: var(--dsw-alias-bg-layer-2, #f3f4f6); }',
        '.mc-team-left-fold:hover { background: var(--dsw-alias-bg-layer-2, #f3f4f6) !important; }',
        '.mc-team-left-section-body { height: 0; scrollbar-width: thin; scrollbar-color: transparent transparent; }',
        `.mc-team-left-section-body:hover { scrollbar-color: ${T.borderStrong} transparent; }`,
        '.mc-team-left-section-body::-webkit-scrollbar { width: 4px; }',
        `.mc-team-left-section-body:hover::-webkit-scrollbar-thumb { background: ${T.borderStrong}; border-radius: 4px; }`,
        '.mc-team-left-section-body[data-more] { mask-image: linear-gradient(black calc(100% - 12px), transparent); }',
        `.mc-team-left-resize::before, .mc-team-left-resize::after { content: ""; position: absolute; top: 50%; left: 50%; width: 100%; height: 2px; transform: translate(-50%, -50%); background: ${T.blue}; opacity: 0; transition: opacity .1s; pointer-events: none; }`,
        '.mc-team-left-resize::after { width: 32px; height: 5px; border-radius: 999px; }',
        '.mc-team-left-resize:hover::before, .mc-team-left-resize:hover::after { opacity: 1; transition-delay: 80ms; }',
        '.mc-team-left-resize:is(:active, :focus-visible)::before, .mc-team-left-resize:is(:active, :focus-visible)::after { opacity: 1; transition: none; }',
        '.mc-team-left .mc-team-left-row-action { opacity: 0; transition: opacity .12s; }',
        '.mc-team-member-name, .mc-team-msg-name, .mc-team-msg-target, .mc-team-automation-label, .mc-team-msg-delivery-side, .mc-team-mention-name, .mc-team-recipient-chip, .mc-team-notepad-member, .mc-team-task-assignee, .mc-team-card-member, .mc-team-participant-name, .mc-team-coordinator-name, .mc-team-overview-member-name, .mc-team-overview-alert-member { text-transform: uppercase; }',
        '.mc-team-right-panel[data-right-kind="member"] .mc-team-right-title { text-transform: uppercase; }',
        // Message text stays drag-selectable even when the shell disables
        // selection on the surrounding chrome; no click is needed first.
        '.mc-team-msg-bubble, .mc-team-msg-name { user-select: text; }',
        '.mc-team-left .mc-team-left-task:hover .mc-team-left-row-action, .mc-team-left .mc-team-left-task:focus-within .mc-team-left-row-action, .mc-team-left .mc-team-left-mr:is(:hover, :focus-within) .mc-team-left-row-action, .mc-team-left .mc-team-session:hover .mc-team-left-row-action { opacity: 1; }',
        '.mc-team-left .mc-team-left-task[draggable="true"] { cursor: grab; }',
        '.mc-team-left .mc-team-left-task.is-dragging { opacity: .4; }',
        '.mc-team-left .mc-team-left-task.is-drop-before { box-shadow: inset 0 2px 0 #4176e6; }',
        '.mc-team-left .mc-team-left-task.is-drop-after { box-shadow: inset 0 -2px 0 #4176e6; }',
        '.mc-team-left .mc-team-left-task-lane { border-radius: 6px; }',
        '.mc-team-left .mc-team-left-task-lane.is-drop-target { background: color-mix(in srgb, #4176e6 10%, transparent); outline: 1px dashed color-mix(in srgb, #4176e6 60%, transparent); outline-offset: -1px; }',
        '.mc-team-left .mc-team-left-task-drop-hint { padding: 2px 8px 6px 16px; font-size: 10.5px; color: var(--dsw-alias-text-l3, #8c93a0); }',
        '.mc-team-left .mc-team-member-drag { visibility: hidden; }',
        '.mc-team-left .mc-team-member:hover .mc-team-member-drag { visibility: visible; }',
        '.mc-team-left .mc-team-member-current-task:hover .mc-team-member-current-title { text-decoration: underline; }',
        '@media (max-width: 640px) {',
        ' .mc-team-left .mc-team-member, .mc-team-left .mc-team-session, .mc-team-left .mc-team-left-task, .mc-team-left .mc-team-left-mr { min-height: 44px !important; }',
        ' .mc-team-left .mc-team-left-section-head { height: 40px !important; }',
        ' .mc-team-left .mc-team-left-head-action, .mc-team-left .mc-team-left-row-action, .mc-team-left .mc-team-left-task-check, .mc-team-left .mc-team-team-switcher, .mc-team-left .mc-team-team-menu-item, .mc-team-left .mc-team-mobile-left-close { min-width: 36px !important; min-height: 36px !important; }',
        ' .mc-team-left .mc-team-left-row-action { opacity: 1 !important; }',
        ' .mc-team-left .mc-team-left-task-completed-toggle, .mc-team-left .mc-team-left-mr-toggle, .mc-team-left .mc-team-archived-toggle { min-height: 36px !important; }',
        ' .mc-team-left .mc-team-member-drag, .mc-team-left .mc-team-left-resize { display: none !important; }',
        ' .mc-team-left .mc-team-approval-card button, .mc-team-left .mc-team-question-card button { min-height: 36px !important; }',
        '}',
      ].join('\n')

      /**
       * Stable callbacks for memoized children: the returned object never
       * changes identity, while every call reaches the latest implementation.
       */
      function useLatestHandlers(handlers) {
        const ref = React.useRef(handlers)
        ref.current = handlers
        const stableRef = React.useRef(null)
        if (stableRef.current === null) stableRef.current = {}
        const stable = stableRef.current
        for (const key of Object.keys(handlers)) {
          if (stable[key] === undefined) stable[key] = (...args) => ref.current[key]?.(...args)
        }
        return stable
      }

      function readLeftNavStorage(key, fallback) {
        try {
          const saved = JSON.parse(window.localStorage?.getItem(key) ?? 'null')
          return saved !== null && typeof saved === 'object' ? Object.assign({}, fallback, saved) : fallback
        } catch {
          return fallback
        }
      }

      function writeLeftNavStorage(key, value) {
        try { window.localStorage?.setItem(key, JSON.stringify(value)) } catch { /* storage may be unavailable */ }
      }

      function useLeftFold(storageKey) {
        const [expanded, setExpanded] = React.useState(() => {
          try { return window.localStorage?.getItem(storageKey) === '1' } catch { return false }
        })
        return [expanded, () => {
          writeLeftNavStorage(storageKey, expanded ? 0 : 1)
          setExpanded(!expanded)
        }]
      }

      function allocateLeftHeights(panels, budget, shares) {
        if (!panels.length) return []
        const minimum = Math.min(LEFT_MIN_BODY, budget / panels.length)
        const heights = []
        let remaining = budget
        let pool = panels.map(({ key, content }, index) => ({
          index,
          weight: (shares ?? LEFT_WEIGHTS)[key],
          limit: shares ? Infinity : Math.max(minimum, content.offsetHeight),
        }))
        while (pool.length) {
          const totalWeight = pool.reduce((sum, panel) => sum + panel.weight, 0)
          let total = 0
          for (const panel of pool) {
            const height = Math.max(minimum, Math.min(panel.limit, remaining * (panel.weight / totalWeight)))
            heights[panel.index] = height
            total += height
          }
          if (Math.abs(total - remaining) < 0.00001) {
            remaining = 0
            break
          }
          const over = total > remaining
          pool = pool.filter(({ index, limit }) => {
            if (heights[index] !== (over ? minimum : limit)) return true
            remaining -= heights[index]
            return false
          })
        }
        heights[heights.length - 1] += remaining
        let boundary = 0
        return heights.map((height) => {
          const start = Math.round(boundary)
          boundary += height
          return Math.round(boundary) - start
        })
      }

      function resizeLeftHeights(initial, split, delta) {
        const heights = initial.slice()
        const direction = Math.sign(delta)
        const receiver = direction > 0 ? split - 1 : split
        let amount = Math.abs(delta)
        for (let index = receiver + direction; amount > 0 && index >= 0 && index < heights.length; index += direction) {
          const transfer = Math.min(amount, Math.max(0, heights[index] - LEFT_MIN_BODY))
          heights[index] -= transfer
          heights[receiver] += transfer
          amount -= transfer
        }
        return heights
      }

      function updateLeftFade(body) {
        body.toggleAttribute('data-more', body.scrollHeight - body.clientHeight - body.scrollTop > 1)
      }

      function useLeftLayout(stackRef, sections) {
        const [shares, setShares] = React.useState(() => {
          const saved = readLeftNavStorage(LEFT_SHARES_KEY, {})
          return LEFT_SECTION_KEYS.every((key) => Number.isFinite(saved[key]) && saved[key] > 0 && saved[key] <= 1)
            && Math.abs(LEFT_SECTION_KEYS.reduce((sum, key) => sum + saved[key], 0) - 1) < 0.00001 ? saved : null
        })
        const layout = React.useRef(null)
        const save = (value) => {
          writeLeftNavStorage(LEFT_SHARES_KEY, value)
          setShares(value)
        }
        const reset = () => save(null)

        React.useLayoutEffect(() => {
          const stack = stackRef.current
          if (!stack) return
          const heads = [...stack.querySelectorAll('.mc-team-left-section-head')]
          const panels = [...stack.querySelectorAll('.mc-team-left-section-body')].map((body) => ({
            key: body.parentElement.dataset.leftSection, body, content: body.firstElementChild,
            handle: body.parentElement.querySelector('.mc-team-left-resize'),
          }))
          let drag = null
          function paint(heights) {
            const total = heights.reduce((sum, height) => sum + height, 0)
            let above = 0
            panels.forEach(({ body, handle }, index) => {
              body.style.height = `${heights[index]}px`
              handle?.setAttribute('aria-valuenow', String(Math.round(100 * above / (total || 1))))
              above += heights[index]
            })
            panels.forEach(({ body }) => updateLeftFade(body))
          }
          function measure() {
            const height = stack.clientHeight
            if (drag && drag.height === height) return
            cancelDrag()
            stack.style.setProperty('--left-head-limit', `${Math.floor(height / heads.length)}px`)
            const budget = Math.max(0, height - heads.reduce((sum, head) => sum + head.offsetHeight, 0))
            paint(allocateLeftHeights(panels, budget, shares))
          }
          function cancelDrag() {
            if (drag?.frame) cancelAnimationFrame(drag.frame)
            drag = null
          }
          function commit(initial, heights) {
            if (heights.every((height, index) => height === initial[index])) return
            const weights = shares ?? LEFT_WEIGHTS
            const total = LEFT_SECTION_KEYS.reduce((sum, key) => sum + weights[key], 0)
            const next = Object.fromEntries(LEFT_SECTION_KEYS.map((key) => [key, weights[key] / total]))
            const openShare = panels.reduce((sum, { key }) => sum + next[key], 0)
            const budget = heights.reduce((sum, height) => sum + height, 0)
            panels.forEach(({ key }, index) => { next[key] = openShare * heights[index] / budget })
            save(next)
          }
          layout.current = {
            start(key, event) {
              if (drag || event.button !== 0 || !event.isPrimary) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              const initial = panels.map(({ body }) => body.clientHeight)
              drag = { initial, heights: initial, split: panels.findIndex((panel) => panel.key === key), start: event.clientY, id: event.pointerId, height: stack.clientHeight }
            },
            move(event) {
              if (drag?.id !== event.pointerId) return
              drag.heights = resizeLeftHeights(drag.initial, drag.split, Math.round(event.clientY - drag.start))
              if (!drag.frame) drag.frame = requestAnimationFrame(() => {
                drag.frame = null
                paint(drag.heights)
              })
            },
            finish(event) {
              if (drag?.id !== event.pointerId) return
              const { initial, split, start } = drag
              cancelDrag()
              if (event.type === 'pointerup') {
                const heights = resizeLeftHeights(initial, split, Math.round(event.clientY - start))
                paint(heights)
                commit(initial, heights)
              } else measure()
            },
            adjust(key, event) {
              if (drag || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
              event.preventDefault()
              const initial = panels.map(({ body }) => body.clientHeight)
              const split = panels.findIndex((panel) => panel.key === key)
              commit(initial, resizeLeftHeights(initial, split, event.key === 'ArrowDown' ? 16 : -16))
            },
          }
          measure()
          const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
          observer?.observe(stack)
          heads.forEach((head) => observer?.observe(head))
          panels.forEach(({ content }) => observer?.observe(content))
          if (!observer) window.addEventListener('resize', measure)
          return () => {
            cancelDrag()
            layout.current = null
            observer?.disconnect()
            window.removeEventListener('resize', measure)
          }
        }, [stackRef, sections, shares])
        return { layout, reset, customized: shares !== null }
      }

      /**
       * The task a member is working on: the Host's `currentTask` when it sends
       * one, otherwise the most recently updated `doing` task assigned to them.
       * Both shapes expose `id`, `number` and `title`.
       */
      // Every open task a member works on (assignee or collaborator), the
      // in-progress one first, then most recently updated.
      function memberTaskRefs(member, tasks) {
        const refs = []
        for (const task of tasks) {
          if (task.status === 'done') continue
          const participants = new Set([task.assigneeId, ...(Array.isArray(task.collaboratorIds) ? task.collaboratorIds : [])])
          if (!participants.has(member.id)) continue
          refs.push(task)
        }
        refs.sort((left, right) => ((left.status === 'doing' ? 0 : 1) - (right.status === 'doing' ? 0 : 1)) || ((right.updatedAt ?? 0) - (left.updatedAt ?? 0)))
        return refs
      }

      function memberIsWorking(member) {
        return member.running === true || member.status === 'running' || arrayOf(member.nativeSessions).some((entry) => entry.running === true)
      }

      function LeftFold({ className, label, count, color, expanded, toggle, title, dropHandlers }) {
        if (!count && !dropHandlers) return null
        return h(
          'button',
          { type: 'button', className: `mc-team-left-fold ${className}`, style: navStyles.foldRow, 'aria-expanded': expanded, title, onClick: toggle, ...dropHandlers },
          h('span', { style: navStyles.chevron, 'aria-hidden': 'true' }, expanded ? '▾' : '▸'),
          h('span', { style: Object.assign({}, styles.dot, { background: color }) }),
          h('span', null, label),
          h('span', { style: navStyles.count }, String(count)),
        )
      }

      function LeftSectionHead(props) {
        const { sectionKey, title, count, alert, collapsed, summary, onToggle, first, children } = props
        return h(
          'div',
          {
            style: Object.assign({}, navStyles.sectionHead, first ? navStyles.sectionHeadFirst : undefined),
            className: `mc-team-left-section-head mc-team-left-section-head-${sectionKey}`,
            role: 'button',
            tabIndex: 0,
            'aria-expanded': collapsed ? 'false' : 'true',
            onClick: (event) => {
              if (event.target.closest('button, select, input, a') !== null) return
              onToggle(sectionKey)
            },
            onKeyDown: (event) => {
              if (event.target !== event.currentTarget) return
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              onToggle(sectionKey)
            },
          },
          h('span', { style: navStyles.chevron, 'aria-hidden': 'true' }, collapsed ? '▸' : '▾'),
          h('span', { style: navStyles.sectionTitle, className: 'mc-team-left-section-title' }, title),
          count === null || count === undefined ? null : h('span', { style: Object.assign({}, navStyles.count, count === 0 ? { color: T.faint, background: 'transparent' } : alert ? navStyles.countAlert : undefined), className: 'mc-team-left-section-count' }, String(count)),
          collapsed && summary ? summary : h('span', { style: { flex: 1 } }),
          children,
        )
      }

      const LeftMemberRow = React.memo(function LeftMemberRow(props) {
        const {
          member, color, active, dragging, dropTarget, working, statusColorValue, statusTitle, tooltip,
          runningCount, jobCount, errorState, approval, completed, completedFlash, taskRefs, effort, inActiveSession, t, handlers,
        } = props
        const taskRefList = Array.isArray(taskRefs) ? taskRefs.slice(0, 4) : []
        return h(
          'div',
          {
            style: Object.assign({}, navStyles.member, active ? navStyles.memberOn : undefined, dragging ? { opacity: 0.42 } : undefined, dropTarget ? { outline: `1px dashed ${T.blue}`, outlineOffset: -2 } : undefined),
            className: `mc-team-member${working ? ' is-working' : ''}${dragging ? ' is-dragging' : ''}${active ? ' is-active' : ''}`,
            role: 'button',
            tabIndex: 0,
            draggable: true,
            title: tooltip,
            'data-member-id': member.id,
            onDragStart: (event) => handlers.memberDragStart(member.id, event),
            onDragOver: (event) => handlers.memberDragOver(member.id, event),
            onDragLeave: (event) => handlers.memberDragLeave(member.id, event),
            onDrop: (event) => handlers.memberDrop(member.id, event),
            onDragEnd: () => handlers.memberDragEnd(),
            onClick: () => handlers.openMember(member.id),
            onDoubleClick: (event) => {
              event.preventDefault()
              event.stopPropagation()
              handlers.openMemberNativeSession(member)
            },
            onKeyDown: (event) => {
              if (event.target !== event.currentTarget) return
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              handlers.openMember(member.id)
            },
          },
          h('span', { style: navStyles.drag, className: 'mc-team-member-drag', title: t('members.dragHint'), 'aria-hidden': 'true' }, '⠿'),
          h(
            'span',
            { style: navStyles.avatarWrap },
            h('span', { style: Object.assign({}, navStyles.avatar, { background: color }) }, initialOf(member.name)),
            member.status === 'new' ? null : h('span', {
              style: Object.assign({}, navStyles.statusDot, { background: statusColorValue }),
              className: `mc-team-member-status${working ? ' is-working' : ''}`,
              title: statusTitle,
            }),
          ),
          h(
            'div',
            { style: navStyles.memberMain },
            h(
              'div',
              { style: navStyles.memberTop },
              h('span', { style: navStyles.memberName, className: 'mc-team-member-name' }, member.name),
              working ? h('span', { style: navStyles.workingBadge, className: 'mc-team-member-working', title: runningCount > 0 ? pluralText(t, 'members.runningSessions', runningCount) : t('members.working') }, h('span', { style: navStyles.workingSpinner }), t('members.working')) : null,
              member.leader ? h('span', { style: navStyles.leaderBadge }, t('members.leader')) : null,
              h('span', { style: { flex: 1 } }),
              h(
                'span',
                { style: navStyles.memberSide },
                member.lastActivityAt ? h('span', {
                  style: navStyles.memberLastActive,
                  className: 'mc-team-member-last-active',
                  title: t('members.lastActiveHint'),
                }, formatTime(member.lastActivityAt)) : null,
                runningCount > 0 ? h('span', { style: navStyles.runBadge, className: 'mc-team-member-running-sessions', title: pluralText(t, 'members.runningSessions', runningCount) }, `▶${runningCount}`) : null,
                jobCount > 0 ? h('button', { type: 'button', style: navStyles.jobBadge, className: 'mc-team-member-jobs', title: t('members.jobsClick'), onClick: (event) => { event.stopPropagation(); handlers.openMemberJobs(member) } }, `⚙${jobCount}`) : null,
                errorState !== null
                  ? h('button', {
                      type: 'button',
                      style: Object.assign({}, navStyles.mark, { background: errorState === 'failed' ? T.error : T.warn, cursor: 'pointer' }),
                      className: 'mc-team-member-error-badge',
                      title: errorState === 'failed' ? t('members.failedClick') : t('members.errorRetrying'),
                      'aria-label': t('members.failedClick'),
                      onClick: (event) => { event.stopPropagation(); handlers.openMemberError(member) },
                    }, '!')
                  : null,
                approval
                  ? h('span', { style: Object.assign({}, navStyles.mark, { background: T.warn }), className: 'mc-team-member-approval', title: t('progress.approval') }, '!')
                  : completed
                    ? h('span', { style: Object.assign({}, navStyles.mark, { background: T.green }), className: `mc-team-member-completed${completedFlash ? ' is-completed-flash' : ''}`, title: t('members.completed') }, '✓')
                    : null,
              ),
            ),
            h(
              'div',
              { style: navStyles.memberModelLine, className: 'mc-team-member-model-line', title: `${t('members.model')}: ${isCodexMember(member) ? 'Codex' : (member.model || t('members.default'))}` },
              h('span', { style: navStyles.memberModel, className: 'mc-team-member-model' }, isCodexMember(member) ? 'Codex' : (shortModelName(member) || t('members.default'))),
              effort ? h('span', { style: navStyles.effortBadge, className: 'mc-team-member-effort', title: `${t('members.effort')}: ${effort}` }, effort) : null,
              member.modelHealth !== null && member.modelHealth !== undefined ? h('span', {
                style: Object.assign({}, navStyles.modelHealthBadge, { color: modelHealthColor(member.modelHealth), borderColor: `color-mix(in srgb, ${modelHealthColor(member.modelHealth)} 45%, transparent)` }),
                className: 'mc-team-member-model-health',
                title: modelHealthTitle(member.modelHealth, t),
                'aria-label': modelHealthTitle(member.modelHealth, t),
              }, 'M') : null,
              h(
                'span',
                { style: navStyles.memberQuickActions, className: 'mc-team-member-quick-actions' },
                h('button', { type: 'button', style: navStyles.memberQuickButton, className: 'mc-team-member-edit', title: t('members.editProfile'), 'aria-label': t('members.editProfile'), onClick: (event) => { event.stopPropagation(); handlers.editMember(member) } }, '✎'),
                h('button', { type: 'button', style: navStyles.memberQuickButton, className: 'mc-team-member-session-toggle', title: inActiveSession ? t('members.removeFromSession') : t('members.addToSession'), 'aria-label': inActiveSession ? t('members.removeFromSession') : t('members.addToSession'), onClick: (event) => { event.stopPropagation(); handlers.toggleMemberSession(member) } }, inActiveSession ? '−' : '+'),
                h('button', { type: 'button', style: Object.assign({}, navStyles.memberQuickButton, { color: T.error }), className: 'mc-team-member-delete', title: t('members.delete'), 'aria-label': t('members.delete'), onClick: (event) => { event.stopPropagation(); handlers.removeMemberFromTeam(member) } }, '×'),
              ),
            ),
            typeof member.role === 'string' && member.role.trim() !== ''
              ? h('div', { style: navStyles.memberRole, className: 'mc-team-member-role' }, member.role)
              : null,
            taskRefList.length > 0
              ? h(
                  'div',
                  { style: navStyles.memberTasks, className: 'mc-team-member-tasks' },
                  taskRefList.map((task) => {
                    const isDoing = task.status === 'doing'
                    return h(
                      'button',
                      {
                        key: task.id,
                        type: 'button',
                        style: Object.assign({}, navStyles.memberTask, isDoing ? undefined : { fontSize: 10 }),
                        className: `mc-team-member-task-ref${isDoing ? ' is-doing' : ''}`,
                        title: `#${task.number ?? ''} ${task.title}`,
                        onClick: (event) => {
                          event.stopPropagation()
                          handlers.openTask(task.id)
                        },
                      },
                      h('span', { style: navStyles.memberTaskNumber }, `#${task.number ?? ''}`),
                      isDoing ? h('span', { style: navStyles.memberTaskTitle, className: 'mc-team-member-current-title' }, task.title) : null,
                    )
                  }),
                  (Array.isArray(taskRefs) ? taskRefs.length : 0) > 4 ? h('span', { style: navStyles.memberTaskMore, className: 'mc-team-member-task-more' }, `+${taskRefs.length - 4}`) : null,
                )
              : null,
          ),
        )
      })

      const LeftTaskRow = React.memo(function LeftTaskRow(props) {
        const { task, number, assigneeName, assigneeColor, collaborators, selected, dragging, dropPlace, t, handlers } = props
        const done = task.status === 'done'
        return h(
          'div',
          {
            style: Object.assign({}, navStyles.row, selected ? navStyles.rowOn : undefined, done ? navStyles.rowMuted : undefined),
            className: `mc-team-left-task${done ? ' is-done' : ''}${dragging ? ' is-dragging' : ''}${dropPlace === 'before' ? ' is-drop-before' : dropPlace === 'after' ? ' is-drop-after' : ''}`,
            role: 'button',
            tabIndex: 0,
            draggable: true,
            'data-task-id': task.id,
            title: task.title,
            onMouseDown: (event) => {
              if (event.target.closest('button')) event.preventDefault()
            },
            onDragStart: (event) => handlers.taskDragStart(task, event),
            onDragEnd: () => handlers.taskDragEnd(),
            onDragOver: (event) => handlers.taskDragOver(task, event),
            onDragLeave: (event) => handlers.taskDragLeave(task, event),
            onDrop: (event) => handlers.taskDropOnRow(task, event),
            onClick: () => handlers.openTask(task.id),
            onKeyDown: (event) => {
              if (event.target !== event.currentTarget) return
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              handlers.openTask(task.id)
            },
          },
          h('button', {
            type: 'button',
            style: navStyles.check,
            className: 'mc-team-left-task-check',
            title: done ? t('tasks.markTodo') : t('tasks.markDone'),
            'aria-label': done ? t('tasks.markTodo') : t('tasks.markDone'),
            onClick: (event) => { event.stopPropagation(); handlers.toggleTaskCompletion(task) },
          }, h('span', { style: Object.assign({}, navStyles.checkBox, done ? navStyles.checkOn : undefined) }, done ? '✓' : h('span', { style: { opacity: 0.45 } }, '✓'))),
          h('span', { style: Object.assign({}, navStyles.taskNumber, task.status === 'review' ? { color: T.green } : undefined), className: task.status === 'review' ? 'mc-team-left-task-number is-review' : 'mc-team-left-task-number' }, `#${number}`),
          h('span', { style: navStyles.rowTitle }, task.title),
          h(SummaryBadge, { summary: task.leadSummary, t }),
          assigneeName === null ? null : h('span', { style: Object.assign({}, navStyles.avatarTiny, { background: assigneeColor }), title: assigneeName }, initialOf(assigneeName)),
          (Array.isArray(collaborators) ? collaborators : []).map((entry) => h('span', { key: entry.id, style: Object.assign({}, navStyles.avatarTiny, { background: entry.color, opacity: 0.8, marginLeft: -7 }), className: 'mc-team-left-task-collaborator', title: `${t('tasks.collaborators')}: ${entry.name}` }, initialOf(entry.name))),
          h('button', {
            type: 'button',
            style: navStyles.rowAction,
            className: 'mc-team-left-task-delete mc-team-left-row-action',
            title: t('tasks.delete'),
            'aria-label': t('tasks.delete'),
            onClick: (event) => { event.stopPropagation(); handlers.deleteTask(task) },
          }, '×'),
        )
      })

      function LeftTeamSwitcher(props) {
        const { t, teams, activeTeam, memberCount, sessionCount, mobileInput, handlers, resetHeights } = props
        const [open, setOpen] = React.useState(false)
        const [renaming, setRenaming] = React.useState(false)
        const [name, setName] = React.useState('')
        const rootRef = React.useRef(null)
        React.useEffect(() => {
          if (!open) return undefined
          const onPointer = (event) => {
            if (rootRef.current !== null && !rootRef.current.contains(event.target)) setOpen(false)
          }
          const onKey = (event) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            setOpen(false)
          }
          window.addEventListener('pointerdown', onPointer, true)
          window.addEventListener('keydown', onKey, true)
          return () => {
            window.removeEventListener('pointerdown', onPointer, true)
            window.removeEventListener('keydown', onKey, true)
          }
        }, [open])
        React.useEffect(() => { if (!open) setRenaming(false) }, [open])
        const saveName = async () => {
          const next = name.trim()
          if (activeTeam === null || next === '' || next === activeTeam.name) {
            setRenaming(false)
            return
          }
          const ok = await handlers.renameTeam(activeTeam.id, next)
          if (ok !== false) {
            setRenaming(false)
            setOpen(false)
          }
        }
        const menuItem = (key, label, onClick, extra) => h('button', {
          key,
          type: 'button',
          style: Object.assign({}, navStyles.menuItem, extra?.on ? navStyles.menuItemOn : undefined),
          className: `mc-team-team-menu-item${extra?.className ? ` ${extra.className}` : ''}`,
          onClick,
        }, label)
        return h(
          'div',
          { ref: rootRef, style: navStyles.head, className: 'mc-team-left-head' },
          h(
            'button',
            {
              type: 'button',
              style: navStyles.switcher,
              className: 'mc-team-team-switcher',
              'aria-haspopup': 'menu',
              'aria-expanded': open ? 'true' : 'false',
              title: t('teams.switch'),
              onClick: () => setOpen((value) => !value),
            },
            h('span', { style: navStyles.teamMark, 'aria-hidden': 'true' }, initialOf(activeTeam?.name ?? t('panel.title')).slice(0, 1)),
            h(
              'span',
              { style: navStyles.teamText },
              h('span', { style: navStyles.teamName }, activeTeam?.name ?? t('panel.title')),
              h('span', { style: navStyles.teamMeta }, activeTeam === null ? t('panel.subtitle') : `${pluralText(t, 'teams.memberCount', memberCount)} · ${pluralText(t, 'teams.sessionCount', sessionCount)}`),
            ),
            h('span', { style: navStyles.caret, 'aria-hidden': 'true' }, open ? '▴' : '▾'),
          ),
          resetHeights ? h('button', { type: 'button', style: navStyles.headAction, className: 'mc-team-left-reset-height mc-team-left-head-action', title: t('panel.resetHeights'), 'aria-label': t('panel.resetHeights'), onClick: resetHeights }, '↺') : null,
          mobileInput ? h('button', { type: 'button', style: navStyles.headAction, className: 'mc-team-mobile-left-close mc-team-left-head-action', title: t('search.close'), onClick: () => handlers.closeMobile() }, '✕') : null,
          open
            ? h(
                'div',
                { style: navStyles.menu, className: 'mc-team-team-menu', role: 'menu' },
                h('div', { style: navStyles.menuLabel }, t('teams.title')),
                h(
                  'div',
                  { className: 'mc-team-list' },
                  teams.length === 0 ? h('div', { style: navStyles.empty }, t('teams.empty')) : teams.map((team) => h(
                    'button',
                    {
                      key: team.id,
                      type: 'button',
                      role: 'menuitemradio',
                      'aria-checked': team.id === activeTeam?.id ? 'true' : 'false',
                      style: Object.assign({}, navStyles.menuItem, team.id === activeTeam?.id ? navStyles.menuItemOn : undefined),
                      className: `mc-team-item mc-team-team-menu-item${team.id === activeTeam?.id ? ' is-active' : ''}`,
                      onClick: () => {
                        setOpen(false)
                        if (team.id !== activeTeam?.id) handlers.setActiveTeam(team.id)
                      },
                    },
                    h('span', { style: { width: 12, color: T.blue, flexShrink: 0 } }, team.id === activeTeam?.id ? '✓' : ''),
                    h('span', { style: navStyles.rowTitle }, team.name),
                    h('span', { style: navStyles.rowMeta }, pluralText(t, 'teams.sessionCount', arrayOf(team.sessions).length)),
                  )),
                ),
                h('div', { style: navStyles.menuDivider }),
                activeTeam !== null && renaming
                  ? h(
                      'div',
                      { style: navStyles.menuForm },
                      h('input', {
                        style: Object.assign({}, styles.input, { flex: 1 }),
                        className: 'mc-team-team-rename-input',
                        value: name,
                        autoFocus: true,
                        maxLength: 120,
                        placeholder: t('teams.name'),
                        onChange: (event) => setName(event.target.value),
                        onKeyDown: (event) => {
                          if (event.key === 'Enter') { event.preventDefault(); void saveName() }
                        },
                      }),
                      h('button', { type: 'button', style: navStyles.primary, className: 'mc-team-team-rename-save', onClick: () => void saveName() }, t('teams.renameSave')),
                    )
                  : activeTeam !== null
                    ? menuItem('rename', `✎ ${t('teams.rename')}`, () => { setName(activeTeam.name); setRenaming(true) }, { className: 'mc-team-team-rename' })
                    : null,
                activeTeam !== null ? menuItem('settings', `⚙ ${t('team.settings')}`, () => { setOpen(false); handlers.openTeamSettings() }, { className: 'mc-team-team-settings-open' }) : null,
                menuItem('new', `+ ${t('teams.new')}`, () => { setOpen(false); handlers.toggleNewTeam() }, { className: 'mc-team-new-team' }),
              )
            : null,
        )
      }

      /**
       * Left column. Order: pending (approvals + questions, hidden when empty),
       * members (fills the remaining height), tasks, sessions (archived folded
       * inside) and merge requests. Sections below members keep a user-sized
       * maximum height; they never reserve space beyond their content.
       */
      function LeftNav(props) {
        const {
          t, teams, activeTeam, members, tasks, liveSessions, archivedSessions, activeSessionId, sessionHighlight,
          mergeRequests, notifications, approvals, questions, activeMemberId, selectedTaskId, persistentErrors, completionMarks,
          memberColor, effortFor, isCodexMember, mobileInput, width, style, busy, probeRunning, mrCheckingId, mrCheckingIds, lastActiveAt,
          newTeamForm, addMemberForm, questionDraft, questionAnswerable,
        } = props
        // On phones the column is a drawer: any action that opens something in
        // the center or right panel also closes the drawer so it is visible.
        const handlers = mobileInput ? Object.assign({}, props.handlers, Object.fromEntries(
          ['openTeamSettings', 'openNewSessionForm', 'openSessionSettingsFor', 'openCreateTask', 'openApprovalDetail', 'openMemberJobs', 'openMemberError', 'openTask', 'openMember', 'openMemberNativeSession']
            .map((key) => [key, (...args) => {
              const result = props.handlers[key](...args)
              props.handlers.closeMobile()
              return result
            }]),
        )) : props.handlers

        const [collapsed, setCollapsed] = React.useState(() => readLeftNavStorage(LEFT_COLLAPSED_KEY, { sessions: true }))
        const [showCompleted, toggleCompleted] = useLeftFold('dsh-team:show-completed-tasks')
        const [showMerged, toggleMerged] = useLeftFold('dsh-team:show-merged-mrs')
        const [archivedOpen, setArchivedOpen] = React.useState(false)
        const toggleArchived = () => setArchivedOpen((value) => !value)
        const [taskMemberFilter, setTaskMemberFilter] = React.useState('')
        const [draggingMemberId, setDraggingMemberId] = React.useState(null)
        const [dropMemberId, setDropMemberId] = React.useState(null)
        const draggingRef = React.useRef(null)
        const [draggingTaskId, setDraggingTaskId] = React.useState(null)
        const [taskDropStatus, setTaskDropStatus] = React.useState(null)
        const [taskDrop, setTaskDrop] = React.useState(null)
        const draggingTaskRef = React.useRef(null)
        const taskDropPending = React.useRef(false)
        const taskClickGuard = React.useRef(0)
        const [taskOrder, setTaskOrder] = React.useState(() => readTaskOrder(activeTeam?.id ?? ''))
        React.useEffect(() => { setTaskOrder(readTaskOrder(activeTeam?.id ?? '')) }, [activeTeam?.id])
        const saveTaskOrder = React.useCallback((next) => {
          setTaskOrder(next)
          try { localStorage.setItem(TASK_ORDER_PREFIX + String(activeTeam?.id ?? ''), JSON.stringify(next)) } catch {}
        }, [activeTeam?.id])
        const leftBodyRef = React.useRef(null)
        const pendingCount = approvals.length + questions.length
        const visible = LEFT_SECTION_KEYS.filter((key) => activeTeam !== null && (key !== 'pending' || pendingCount > 0))
        const expanded = visible.filter((key) => collapsed[key] !== true)
        const { layout, reset, customized } = useLeftLayout(leftBodyRef, `${visible.join(',')}:${expanded.join(',')}`)

        React.useEffect(() => { writeLeftNavStorage(LEFT_COLLAPSED_KEY, collapsed) }, [collapsed])
        React.useLayoutEffect(() => {
          const membersBody = leftBodyRef.current?.querySelector('.mc-team-members')
          if (membersBody && addMemberForm) membersBody.scrollTop = 0
        }, [Boolean(addMemberForm)])
        React.useEffect(() => {
          if (taskMemberFilter !== '' && taskMemberFilter !== '__none' && !members.some((member) => member.id === taskMemberFilter)) setTaskMemberFilter('')
        }, [members, taskMemberFilter])

        const toggleSection = (key) => setCollapsed((current) => Object.assign({}, current, { [key]: current[key] !== true }))

        // Dragging a task onto another status group moves it on the board, and
        // dropping it between two rows also stores that order; the lane itself
        // is the drop target so empty groups keep working.
        function finishTaskDrag() {
          draggingTaskRef.current = null
          taskClickGuard.current = Date.now() + 300
          setDraggingTaskId(null)
          setTaskDropStatus(null)
          setTaskDrop(null)
        }

        function taskDropSource(status, event) {
          const drag = draggingTaskRef.current
          if (!drag || (status === 'done' && drag.task.status !== 'doing')) return null
          // A newly visible drop target may appear under the pointer. Require a deliberate vertical move.
          if (drag.startY !== null && Math.abs(event.clientY - drag.startY) < 8) return null
          drag.startY = null
          return drag.task
        }

        async function commitTaskDrop(task, status, targetId, place) {
          if (!tasks.some((current) => current.id === task.id && current.status === task.status)) return
          // Keep hidden assignees in the order and leave it untouched on a failed move.
          const target = orderedTaskGroup(tasks, status, taskOrder).map((entry) => entry.id).filter((id) => id !== task.id)
          const anchor = target.indexOf(targetId)
          if (anchor < 0 && status === 'done') target.unshift(task.id)
          else if (anchor < 0) target.push(task.id)
          else target.splice(anchor + (place === 'after' ? 1 : 0), 0, task.id)
          const next = { ...taskOrder, [status]: target }
          if (task.status !== status) {
            taskDropPending.current = true
            try {
              if (!(await handlers.moveTask(task, { status }))) return
            } finally {
              taskDropPending.current = false
            }
            if (next[task.status]) next[task.status] = next[task.status].filter((id) => id !== task.id)
          }
          saveTaskOrder(next)
        }

        /** Drop placement of the row under the pointer: upper half inserts before it, lower half after. */
        function taskDropPlaceOf(event) {
          const rect = event.currentTarget.getBoundingClientRect()
          return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
        }

        function taskLaneHandlers(status) {
          return {
            onDragOver: (event) => {
              if (taskDropSource(status, event) === null) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'move'
              if (taskDropStatus !== status) setTaskDropStatus(status)
            },
            onDragLeave: (event) => {
              if (event.currentTarget.contains(event.relatedTarget)) return
              if (taskDropStatus === status) setTaskDropStatus(null)
            },
            onDrop: (event) => {
              const task = taskDropSource(status, event)
              if (task === null) return
              event.preventDefault()
              finishTaskDrag()
              void commitTaskDrop(task, status, null, 'after')
            },
          }
        }

        const rowHandlers = useLatestHandlers({
          openMember: handlers.openMember,
          editMember: handlers.editMember,
          toggleMemberSession: handlers.toggleMemberSession,
          removeMemberFromTeam: handlers.removeMemberFromTeam,
          openMemberNativeSession: handlers.openMemberNativeSession,
          openMemberJobs: handlers.openMemberJobs,
          openMemberError: handlers.openMemberError,
          openTask: handlers.openTask,
          toggleTaskCompletion: handlers.toggleTaskCompletion,
          deleteTask: handlers.deleteTask,
          taskDragStart: (task, event) => {
            if (taskDropPending.current || event.target !== event.currentTarget) {
              event.preventDefault()
              return
            }
            const drag = { task, startY: event.clientY }
            draggingTaskRef.current = drag
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('application/x-dsh-team-task', task.id)
            // Chromium can cancel dragstart if revealing empty groups changes the list layout immediately.
            requestAnimationFrame(() => {
              if (draggingTaskRef.current === drag) setDraggingTaskId(task.id)
            })
          },
          taskDragEnd: () => finishTaskDrag(),
          taskDragOver: (task, event) => {
            if (taskDropSource(task.status, event) === null) return
            event.preventDefault()
            event.stopPropagation()
            event.dataTransfer.dropEffect = 'move'
            const place = taskDropPlaceOf(event)
            setTaskDrop((current) => (current !== null && current.id === task.id && current.place === place ? current : { id: task.id, status: task.status, place }))
          },
          taskDragLeave: (task, event) => {
            if (event.currentTarget.contains(event.relatedTarget)) return
            setTaskDrop((current) => (current !== null && current.id === task.id ? null : current))
          },
          taskDropOnRow: (task, event) => {
            const dragged = taskDropSource(task.status, event)
            if (dragged === null) return
            event.preventDefault()
            event.stopPropagation()
            const place = taskDropPlaceOf(event)
            finishTaskDrag()
            if (dragged.id !== task.id) void commitTaskDrop(dragged, task.status, task.id, place)
          },
          memberDragStart: (memberId, event) => {
            draggingRef.current = memberId
            setDraggingMemberId(memberId)
            setDropMemberId(null)
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('text/plain', memberId)
          },
          memberDragOver: (memberId, event) => {
            const dragging = draggingRef.current
            if (dragging === null || dragging === memberId) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setDropMemberId(memberId)
          },
          memberDragLeave: (memberId, event) => {
            if (event.currentTarget.contains(event.relatedTarget)) return
            setDropMemberId((current) => current === memberId ? null : current)
          },
          memberDrop: (memberId, event) => {
            event.preventDefault()
            const draggedId = draggingRef.current ?? event.dataTransfer.getData('text/plain')
            draggingRef.current = null
            setDraggingMemberId(null)
            setDropMemberId(null)
            handlers.reorderMember(draggedId, memberId)
          },
          memberDragEnd: () => {
            draggingRef.current = null
            setDraggingMemberId(null)
            setDropMemberId(null)
          },
        })

        function renderResize(key) {
          return h('div', {
            className: `mc-team-left-resize mc-team-left-resize-${key}`,
            style: navStyles.resize,
            title: t('panel.resizeSection'),
            role: 'separator',
            tabIndex: 0,
            'aria-orientation': 'horizontal',
            'aria-label': t('panel.resizeSection'),
            onPointerDown: (event) => layout.current?.start(key, event),
            onPointerMove: (event) => layout.current?.move(event),
            onPointerUp: (event) => layout.current?.finish(event),
            onPointerCancel: (event) => layout.current?.finish(event),
            onLostPointerCapture: (event) => layout.current?.finish(event),
            onKeyDown: (event) => layout.current?.adjust(key, event),
            onDoubleClick: reset,
          })
        }

        function renderSection(key, title, count, actions, content, options = {}) {
          if (!visible.includes(key)) return null
          const isOpen = expanded.includes(key)
          return h(
            'section',
            {
              key,
              style: navStyles.section,
              className: `mc-team-left-section mc-team-left-section-${key}${options.className ? ` ${options.className}` : ''}${isOpen ? '' : ' is-collapsed'}`,
              'data-left-section': key,
            },
            expanded.indexOf(key) > 0 ? renderResize(key) : null,
            h(LeftSectionHead, { sectionKey: key, title, count, alert: options.alert, summary: options.summary, collapsed: !isOpen, first: visible[0] === key, onToggle: toggleSection }, actions),
            isOpen ? h('div', {
              style: navStyles.sectionBody,
              className: `mc-team-left-section-body ${options.bodyClassName ?? `mc-team-left-${key}-body`}`,
              onScroll: (event) => updateLeftFade(event.currentTarget),
            }, h('div', { style: navStyles.content, className: 'mc-team-left-content' }, options.before, content)) : null,
          )
        }

        // ---- pending: approvals and questions ----
        const pendingContent = pendingCount > 0 ? h(
          React.Fragment,
          null,
          approvals.length > 0
            ? h(
                'div',
                { className: 'mc-team-approvals' },
                approvals.map((approval) => h(
                  'div',
                  {
                    key: approval.id,
                    style: Object.assign({}, navStyles.card, { cursor: 'pointer' }),
                    className: 'mc-team-approval-card',
                    role: 'button',
                    tabIndex: 0,
                    title: t('approvals.viewDetail'),
                    onClick: (event) => {
                      if (event.target.closest('button') !== null) return
                      handlers.openApprovalDetail(approval.id)
                    },
                    onKeyDown: (event) => {
                      if (event.target !== event.currentTarget) return
                      if (event.key !== 'Enter' && event.key !== ' ') return
                      event.preventDefault()
                      handlers.openApprovalDetail(approval.id)
                    },
                  },
                  h(
                    'div',
                    { style: navStyles.cardHead },
                    h('span', { style: Object.assign({}, navStyles.avatarTiny, { background: memberColor(approval.memberId) }) }, initialOf(approval.memberName)),
                    h('span', { style: navStyles.cardMember, title: approval.memberName }, approval.memberName),
                    h('span', { style: navStyles.cardTool, title: approval.toolName }, approval.toolName),
                    h('span', { style: { flex: 1 } }),
                    approval.at ? h('span', { style: navStyles.rowMeta, title: approval.threadTitle ?? approval.sessionTitle ?? '' }, formatTime(approval.at)) : null,
                  ),
                  approval.reviewStage ? h('div', { className: 'mc-team-approval-stage', style: navStyles.cardReason }, approvalStageText(approval, t)) : null,
                  approval.reason ? h('div', { style: navStyles.cardReason, title: approval.reason }, approval.reason) : null,
                  h(
                    'div',
                    { style: navStyles.cardActions },
                    h('button', { type: 'button', style: navStyles.danger, className: 'mc-team-approval-reject', disabled: busy, onClick: (event) => { event.stopPropagation(); handlers.respondApproval(approval, 'reject') } }, t('approvals.reject')),
                    h('button', { type: 'button', style: navStyles.primary, className: 'mc-team-approval-allow', disabled: busy, onClick: (event) => { event.stopPropagation(); handlers.respondApproval(approval, 'allow') } }, t('approvals.allow')),
                  ),
                )),
              )
            : null,
          questions.length > 0
            ? h(
                'div',
                { className: 'mc-team-questions' },
                questions.map((pending) => h(
                  'div',
                  { key: pending.id, style: Object.assign({}, navStyles.card, { borderColor: `color-mix(in srgb, ${T.blue} 35%, ${T.border})` }), className: 'mc-team-question-card' },
                  h(
                    'div',
                    { style: navStyles.cardHead },
                    h('span', { style: Object.assign({}, navStyles.avatarTiny, { background: memberColor(pending.memberId) }) }, initialOf(pending.memberName)),
                    h('span', { style: navStyles.cardMember, title: pending.memberName }, pending.memberName),
                    h('span', { style: Object.assign({}, navStyles.rowMeta, { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }), title: pending.sessionTitle ?? '' }, pending.threadTitle ?? pending.sessionTitle ?? ''),
                  ),
                  arrayOf(pending.questions).map((question) => {
                    const draft = questionDraft(pending.id, question.id)
                    const toggleOption = (label) => {
                      const selected = question.multiSelect === true
                        ? (draft.selected.includes(label) ? draft.selected.filter((entry) => entry !== label) : [...draft.selected, label])
                        : [label]
                      handlers.updateQuestionDraft(pending.id, question.id, { selected })
                    }
                    return h(
                      'div',
                      { key: question.id, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                      question.header ? h('div', { style: navStyles.questionTitle }, question.header) : null,
                      h('div', { style: navStyles.questionText }, question.question),
                      // Details are the question's context: never clamp them.
                      question.detail ? h('div', { style: navStyles.questionDetail, className: 'mc-team-question-detail' }, question.detail) : null,
                      arrayOf(question.options).length > 0
                        ? h(
                            'div',
                            { style: navStyles.questionOptions },
                            arrayOf(question.options).map((option) => h(
                              'button',
                              {
                                key: option.label,
                                type: 'button',
                                style: Object.assign({}, navStyles.questionOption, draft.selected.includes(option.label) ? navStyles.questionOptionOn : undefined),
                                title: option.description ?? '',
                                onClick: () => toggleOption(option.label),
                              },
                              option.label,
                            )),
                          )
                        : null,
                      h('input', {
                        style: styles.input,
                        value: draft.custom,
                        placeholder: t('questions.custom'),
                        onChange: (event) => handlers.updateQuestionDraft(pending.id, question.id, { custom: event.target.value }),
                      }),
                    )
                  }),
                  h(
                    'div',
                    { style: navStyles.cardActions },
                    h('button', { type: 'button', style: navStyles.primary, className: 'mc-team-question-submit', disabled: busy || !questionAnswerable(pending), onClick: () => handlers.submitQuestion(pending) }, t('questions.submit')),
                  ),
                )),
              )
            : null,
        ) : null

        // A direct visit to pending requests must work even if the sidebar section was collapsed.
        if (props.pendingOnly) {
          return h('aside', {
            className: 'mc-team-left is-mobile-open mc-team-mobile-pending-panel', style: styles.left,
            'aria-label': t('left.pending'),
          },
          h('style', null, NAV_CSS),
          h('div', { style: styles.header },
            h('strong', null, t('left.pending'), ' · ', pendingCount),
            h('span', { style: styles.grow }),
            h('button', {
              type: 'button', className: 'mc-team-mobile-left-close', style: styles.headerIconButton,
              'aria-label': t('approvals.close'), onClick: handlers.closeMobile,
            }, '✕')),
          h('div', { style: { minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: '6px 10px 16px' } }, pendingContent))
        }

        // ---- members ----
        const notificationByMember = new Map()
        for (const item of notifications) {
          if (typeof item?.memberId !== 'string') continue
          const entry = notificationByMember.get(item.memberId) ?? { approval: false, completed: false }
          if (item.kind === 'approval') entry.approval = true
          if (item.kind === 'completed') entry.completed = true
          notificationByMember.set(item.memberId, entry)
        }
        // Most recent activity first, the same value the row displays; running
        // members only win ties, so an idle member with fresher activity still
        // ranks above a running one that has not reported anything for longer.
        const memberLastActiveAt = (member) => {
          const host = Number(member?.lastActivityAt)
          if (Number.isFinite(host) && host > 0) return host
          const value = typeof lastActiveAt === 'function' && member !== null && member !== undefined ? lastActiveAt(member.id) : 0
          return Number.isFinite(Number(value)) ? Number(value) : 0
        }
        const orderedMembers = [...members].sort((left, right) => {
          const delta = memberLastActiveAt(right) - memberLastActiveAt(left)
          if (delta !== 0) return delta
          const leftWorking = memberIsWorking(left) ? 1 : 0
          const rightWorking = memberIsWorking(right) ? 1 : 0
          return rightWorking - leftWorking
        })
        const memberContent = orderedMembers.length === 0
          ? h('div', { style: navStyles.empty }, t('members.empty'))
          : orderedMembers.map((member) => {
              const working = memberIsWorking(member)
              const persistent = persistentErrors[member.id] === true
              const notification = notificationByMember.get(member.id) ?? null
              const effort = isCodexMember(member) ? '' : effortFor(member)
              const runningCount = arrayOf(member.nativeSessions).filter((entry) => entry.running === true || entry.status === 'running').length
              const statusTitle = member.status === 'error' && !persistent ? t('members.errorRetrying') : statusLabel(member.status, t)
              const tooltip = [
                member.name,
                typeof member.role === 'string' && member.role.trim() !== '' ? member.role : null,
                `${statusTitle} · ${healthLabel(member.health, t)}`,
                isCodexMember(member) ? 'Codex' : `${t('members.model')}: ${member.model || t('members.default')}${effort ? ` · ${t('members.effort')}: ${effort}` : ''}`,
                pluralText(t, 'members.sessionCount', member.sessionCount ?? 0),
                (member.taskCounts?.total ?? 0) > 0 ? pluralText(t, 'tasks.total', member.taskCounts.total) : null,
              ].filter(Boolean).join('\n')
              return h(LeftMemberRow, {
                key: member.id,
                member,
                color: memberColor(member),
                active: activeMemberId === member.id,
                dragging: draggingMemberId === member.id,
                dropTarget: dropMemberId === member.id && draggingMemberId !== null && draggingMemberId !== member.id,
                working,
                statusColorValue: working ? T.blue : statusColor(member.status, persistent),
                statusTitle,
                tooltip,
                runningCount,
                jobCount: Number(member.backgroundJobs) || 0,
                effort,
                inActiveSession: activeSessionId !== null && liveSessions.some((session) => session.id === activeSessionId && arrayOf(session.participantIds).includes(member.id)),
                errorState: member.status === 'error' ? (persistent ? 'failed' : 'retrying') : null,
                approval: notification?.approval === true,
                completed: notification?.completed === true || completionMarks[member.id] === true,
                completedFlash: completionMarks[member.id] === true,
                taskRefs: memberTaskRefs(member, tasks),
                t,
                handlers: rowHandlers,
              })
            })

        // ---- tasks ----
        const memberById = new Map(members.map((member) => [member.id, member]))
        const filteredTasks = taskMemberFilter === ''
          ? tasks
          : tasks.filter((task) => (taskMemberFilter === '__none' ? !memberById.has(task.assigneeId) : task.assigneeId === taskMemberFilter))
        const openTaskCount = tasks.filter((task) => task.status !== 'done').length
        const unreadSummaries = tasks.filter((task) => task.leadSummary && !task.leadSummary.readAt)
        const taskRow = (task) => {
          const assignee = memberById.get(task.assigneeId) ?? null
          const collaborators = (Array.isArray(task.collaboratorIds) ? task.collaboratorIds : [])
            .filter((id) => id !== task.assigneeId)
            .map((id) => {
              const member = memberById.get(id)
              return member === undefined ? null : { id, name: member.name, color: memberColor(member) }
            })
            .filter(Boolean)
          return h(LeftTaskRow, {
            key: task.id,
            task,
            number: task.number ?? (tasks.indexOf(task) + 1),
            assigneeName: assignee?.name ?? null,
            assigneeColor: assignee === null ? null : memberColor(assignee),
            collaborators,
            selected: selectedTaskId === task.id,
            dragging: draggingTaskId === task.id,
            dropPlace: taskDrop !== null && taskDrop.id === task.id ? taskDrop.place : null,
            t,
            handlers: rowHandlers,
          })
        }
        // While a task is being dragged every group is shown so an empty status
        // still has a place to drop into.
        const taskGroups = LEFT_TASK_GROUPS
          .map((status) => ({ status, list: orderedTaskGroup(filteredTasks, status, taskOrder) }))
          .filter((group) => group.list.length > 0 || draggingTaskId !== null)
        const doneTasks = orderedTaskGroup(filteredTasks, 'done', taskOrder)
        const canComplete = draggingTaskId !== null && draggingTaskRef.current?.task.status === 'doing'
        const taskContent = h(
          React.Fragment,
          null,
          taskGroups.length === 0 ? h('div', { style: navStyles.empty, className: 'mc-team-left-tasks-empty' }, t('tasks.leftEmpty')) : null,
          taskGroups.map((group) => h(
            'div',
            Object.assign({
              key: group.status,
              // Do not shift the completed heading or rows when the drag reveals empty groups.
              style: canComplete && !group.list.length ? { order: 1 } : undefined,
              className: `mc-team-left-task-lane${taskDropStatus === group.status ? ' is-drop-target' : ''}`,
            }, taskLaneHandlers(group.status)),
            h(
              'div',
              { style: navStyles.groupHead, className: `mc-team-left-task-group mc-team-left-task-group-${group.status}` },
              h('span', { style: Object.assign({}, styles.dot, { background: taskStatusColor(group.status) }) }),
              h('span', null, t(`tasks.status.${group.status}`)),
              h('span', { style: navStyles.count }, String(group.list.length)),
            ),
            group.list.length === 0 ? h('div', { className: 'mc-team-left-task-drop-hint' }, t('tasks.leftDropHere')) : null,
            group.list.map(taskRow),
          )),
          h(LeftFold, {
            className: `mc-team-left-task-completed-toggle mc-team-left-task-lane${taskDropStatus === 'done' ? ' is-drop-target' : ''}`,
            label: t('tasks.status.done'), count: doneTasks.length,
            dropHandlers: canComplete ? {
              ...taskLaneHandlers('done'),
              style: { ...navStyles.foldRow, position: 'sticky', bottom: 0, zIndex: 1, background: T.sidebar },
            } : undefined,
            expanded: showCompleted, toggle: toggleCompleted, color: taskStatusColor('done'),
            title: showCompleted ? t('tasks.leftHideCompleted') : t('tasks.leftShowCompleted'),
          }),
          showCompleted && doneTasks.length > 0 ? h('div', { className: 'mc-team-left-tasks-completed' }, doneTasks.map(taskRow)) : null,
        )
        const taskHeading = unreadSummaries.length === 0 ? t('tasks.leftTitle') : h(React.Fragment, null,
          t('tasks.leftTitle'), h('span', {
            className: 'mc-team-unread-summaries', title: t('tasks.summaryUnread', { n: unreadSummaries.length }),
            'aria-label': t('tasks.summaryUnread', { n: unreadSummaries.length }),
            style: { color: T.blue, fontSize: 11, marginLeft: 6 },
          }, '● ', unreadSummaries.length))
        const taskActions = h(
          React.Fragment,
          null,
          members.length > 0
            ? h(
                'select',
                {
                  style: Object.assign({}, navStyles.headSelect, { minWidth: 0 }),
                  className: 'mc-team-left-task-filter',
                  value: taskMemberFilter,
                  title: t('tasks.filterMember'),
                  'aria-label': t('tasks.filterMember'),
                  onChange: (event) => setTaskMemberFilter(event.target.value),
                },
                h('option', { value: '' }, t('tasks.filterAll')),
                members.map((member) => h('option', { key: member.id, value: member.id }, member.name)),
                h('option', { value: '__none' }, t('tasks.unassigned')),
              )
            : null,
          h('button', { type: 'button', style: navStyles.headAction, className: 'mc-team-left-task-add mc-team-left-head-action', title: t('tasks.leftAdd'), 'aria-label': t('tasks.leftAdd'), onClick: () => handlers.openCreateTask('todo') }, '+'),
        )

        // ---- sessions ----
        const sessionRunDot = (session) => arrayOf(session.participants).some((participant) => participant.status === 'running')
          ? h('span', { style: navStyles.runDot, title: t('members.working') }) : null
        const activeSession = liveSessions.find((session) => session.id === activeSessionId)
        const sessionSummary = activeSession ? h(React.Fragment, null,
          h('span', { style: navStyles.sessionSummary, className: 'mc-team-left-session-summary', title: activeSession.title }, `· ${activeSession.title}`),
          sessionRunDot(activeSession),
        ) : null
        const sessionRow = (session) => {
          const active = session.id === activeSessionId
          return h(
            'div',
            {
              key: session.id,
              style: Object.assign({}, navStyles.row, active && sessionHighlight ? navStyles.rowOn : undefined),
              className: `mc-team-session${active ? ' is-active' : ''}`,
              role: 'button',
              tabIndex: 0,
              'data-session-id': session.id,
              title: session.title,
              onClick: () => handlers.selectSession(session.id),
              onKeyDown: (event) => {
                if (event.target !== event.currentTarget) return
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                handlers.selectSession(session.id)
              },
            },
            active ? h('span', { style: navStyles.activeBar }) : null,
            h('span', { style: Object.assign({}, navStyles.rowTitle, active ? { fontWeight: 650 } : undefined) }, session.title),
            sessionRunDot(session),
            h('span', { style: navStyles.rowMeta, title: pluralText(t, 'sessions.messages', session.messageCount ?? 0) }, String(session.messageCount ?? 0)),
            h('button', {
              type: 'button',
              style: navStyles.rowAction,
              className: 'mc-team-session-settings mc-team-left-row-action',
              title: t('session.settings'),
              'aria-label': t('session.settings'),
              onClick: (event) => { event.stopPropagation(); handlers.openSessionSettingsFor(session.id) },
            }, '⚙'),
          )
        }
        const sessionContent = h(
          React.Fragment,
          null,
          liveSessions.length === 0 ? h('div', { style: navStyles.empty }, t('sessions.empty')) : h('div', { className: 'mc-team-sessions' }, liveSessions.map(sessionRow)),
          h(LeftFold, {
            className: 'mc-team-archived-sessions-head mc-team-archived-toggle', label: t('sessions.archivedTitle'), count: archivedSessions.length,
            expanded: archivedOpen, toggle: toggleArchived, color: T.faint,
          }),
          archivedOpen && archivedSessions.length > 0
            ? h(
                'div',
                { className: 'mc-team-archived-sessions' },
                archivedSessions.map((session) => h(
                  'div',
                  { key: session.id, style: Object.assign({}, navStyles.row, navStyles.rowMuted, { cursor: 'default' }), className: 'mc-team-session is-archived', 'data-session-id': session.id, title: session.title },
                  h('span', { style: navStyles.rowTitle }, session.title),
                  h('span', { style: navStyles.rowMeta, title: pluralText(t, 'sessions.messages', session.messageCount ?? 0) }, String(session.messageCount ?? 0)),
                  h('button', { type: 'button', style: Object.assign({}, navStyles.rowAction, { width: 'auto', fontSize: 11, color: T.muted, opacity: 1 }), className: 'mc-team-session-unarchive', title: t('sessions.unarchive'), onClick: () => handlers.unarchiveTeamSession(session.id) }, t('sessions.unarchive')),
                )),
              )
            : null,
        )

        // ---- merge requests ----
        const openMergeRequestCount = mergeRequests.filter((mr) => mr.status !== 'merged' && mr.status !== 'closed').length
        const openMergeRequests = mergeRequests.filter((mr) => mr.status !== 'closed' && mr.status !== 'merged').slice().reverse()
        const mergedMergeRequests = mergeRequests.filter((mr) => mr.status === 'merged').slice().reverse()
        const taskById = new Map(tasks.map((task) => [task.id, task]))
        const memberByName = new Map(members.map((member) => [String(member.name ?? '').toLowerCase(), member]))
        const isMrChecking = (id) => (mrCheckingIds instanceof Set ? mrCheckingIds.has(id) : mrCheckingId === id)
        const mrRow = (mr) => {
              const author = memberById.get(mr.authorId) ?? null
              const task = taskById.get(mr.taskId) ?? null
              const badge = mergeRequestBadge(mr)
              const merged = mr.status === 'merged'
              const closed = mr.status === 'closed'
              const reviewers = Array.isArray(mr.reviewers)
                ? mr.reviewers.filter((name) => typeof name === 'string' && name.trim() !== '')
                : []
              const reviewerText = reviewers.length === 0
                ? ''
                : t('mrs.reviewers', { names: reviewers.join(t('mrs.reviewerSeparator')) })
              return h(
                'div',
                {
                  key: mr.id,
                  style: navStyles.row,
                  className: 'mc-team-left-mr',
                  'data-mr-id': mr.id,
                  role: 'button',
                  title: `${mr.title}${mr.sourceBranch ? ` · ${mr.sourceBranch}` : ''}${reviewerText ? `\n${reviewerText}` : ''}\n${t('mrs.openAndRefresh')}`,
                  onClick: (event) => {
                    if (event.target.closest('a,button') !== null) return
                    if (typeof mr.url === 'string' && mr.url !== '') window.open(mr.url, '_blank', 'noopener,noreferrer')
                    handlers.refreshMergeRequest(mr)
                  },
                },
                h('span', { style: Object.assign({}, navStyles.mrStatus, merged ? navStyles.mrStatusMerged : undefined) }, isMrChecking(mr.id) ? t('mrs.checking') : merged ? t('mrs.merged') : closed ? t('mrs.closed') : t('mrs.open')),
                h('a', {
                  href: mr.url,
                  target: '_blank',
                  rel: 'noreferrer',
                  style: Object.assign({}, navStyles.mrTitle, merged ? { color: T.faint } : undefined),
                  className: 'mc-team-left-mr-title',
                  onClick: (event) => { event.stopPropagation(); handlers.refreshMergeRequest(mr) },
                }, `${badge === null ? '' : `${badge} `}${mr.title}`),
                task === null ? null : h('span', { style: navStyles.taskNumber, title: task.title }, `#${task.number ?? ''}`),
                author === null ? null : h('span', { style: Object.assign({}, navStyles.avatarTiny, { background: memberColor(author) }), title: author.name }, initialOf(author.name)),
                reviewers.length === 0 ? null : h(
                  'span',
                  { style: navStyles.mrReviewers, className: 'mc-team-left-mr-reviewers', title: reviewerText },
                  reviewers.map((name) => {
                    const matched = memberByName.get(name.toLowerCase()) ?? null
                    const color = matched !== null ? memberColor(matched) : avatarColor(name)
                    return h('span', {
                      key: name,
                      style: Object.assign({}, navStyles.avatarTiny, navStyles.mrReviewerAvatar, { background: color }),
                      className: 'mc-team-left-mr-reviewer',
                      title: t('mrs.reviewers', { names: name }),
                    }, initialOf(name))
                  }),
                ),
                !merged ? h('button', {
                  type: 'button',
                  style: navStyles.rowAction,
                  className: 'mc-team-left-mr-merge mc-team-left-row-action',
                  title: t('mrs.markMerged'),
                  'aria-label': t('mrs.markMerged'),
                  onClick: (event) => { event.stopPropagation(); handlers.markMergeRequestMerged(mr) },
                }, '✓') : null,
                h('button', {
                  type: 'button',
                  style: navStyles.rowAction,
                  className: 'mc-team-left-mr-delete mc-team-left-row-action',
                  title: t('mrs.delete'),
                  'aria-label': t('mrs.delete'),
                  onClick: (event) => { event.stopPropagation(); handlers.deleteMergeRequest(mr) },
                }, '×'),
              )
            }
        const mrContent = h(
          React.Fragment,
          null,
          openMergeRequests.length === 0 ? h('div', { style: navStyles.empty, className: 'mc-team-left-mrs-empty' }, mergeRequests.length === 0 ? t('mrs.emptyAll') : t('mrs.empty')) : openMergeRequests.map(mrRow),
          h(LeftFold, {
            className: 'mc-team-left-mr-toggle', label: t('mrs.merged'), count: mergedMergeRequests.length,
            expanded: showMerged, toggle: toggleMerged, color: T.blue,
            title: showMerged ? t('mrs.hideMerged') : t('mrs.showMerged'),
          }),
          showMerged ? mergedMergeRequests.map(mrRow) : null,
        )

        const children = [
          renderSection('sessions', t('sessions.title'), liveSessions.length, h('button', {
            type: 'button', style: navStyles.headAction, className: 'mc-team-new-session-open mc-team-left-head-action',
            title: t('sessions.new'), 'aria-label': t('sessions.new'), onClick: () => handlers.openNewSessionForm(),
          }, '+'), sessionContent, { className: 'mc-team-left-sessions', summary: sessionSummary }),
          renderSection('pending', t('left.pending'), pendingCount, null, pendingContent, { alert: true, className: 'mc-team-pending' }),
          renderSection('members', t('members.title'), members.length, h(
            React.Fragment,
            null,
            h('button', { type: 'button', style: navStyles.headAction, className: 'mc-team-probe-members mc-team-left-head-action', title: probeRunning === true ? t('members.probeRunning') : t('members.probeHint'), 'aria-label': t('members.probe'), disabled: busy || probeRunning === true, onClick: () => handlers.probeAllMembers() }, '◎'),
            h('button', { type: 'button', style: navStyles.headAction, className: 'mc-team-add-member-toggle mc-team-left-head-action', title: t('members.add'), 'aria-label': t('members.add'), onClick: () => handlers.toggleAddMember() }, '+'),
          ), memberContent, { className: 'mc-team-members-section', bodyClassName: 'mc-team-members', before: addMemberForm }),
          renderSection('tasks', taskHeading, openTaskCount, taskActions, taskContent, { className: 'mc-team-left-tasks' }),
          renderSection('mrs', t('mrs.leftTitle'), openMergeRequestCount, null, mrContent, { className: 'mc-team-left-mrs' }),
        ]

        return h(
          'aside',
          {
            style: Object.assign({}, styles.left, style, { width, minWidth: 0, flexShrink: 0 }),
            className: `mc-team-left${mobileInput ? ' is-mobile-open' : ''}`,
            onClickCapture: (event) => {
              if (event.detail > 0 && Date.now() < taskClickGuard.current && event.target.closest('.mc-team-left-task, .mc-team-left-task-completed-toggle')) {
                event.stopPropagation()
                return
              }
              if (!mobileInput) return
              if (event.target.closest('.mc-team-item, .mc-team-session:not(.is-archived), .mc-team-left-task, .mc-team-member') !== null && event.target.closest('button.mc-team-left-row-action, .mc-team-left-task-check') === null) handlers.closeMobile()
            },
          },
          h('style', null, NAV_CSS),
          h(LeftTeamSwitcher, { t, teams, activeTeam, memberCount: members.length, sessionCount: liveSessions.length, mobileInput, handlers, resetHeights: customized && activeTeam ? reset : null }),
          newTeamForm,
          activeTeam === null
            ? h('div', { style: navStyles.empty }, t('teams.empty'))
            : h('div', { ref: leftBodyRef, style: navStyles.body, className: 'mc-team-left-body' }, children),
        )
      }
