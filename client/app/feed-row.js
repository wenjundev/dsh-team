      // Read tracking for member messages: a message becomes read once it is
      // clicked, or after it has stayed in the viewport for READ_DWELL_MS.
      // The mark is browser-local and kept in a tiny observable store, so
      // reading one message re-renders only that row.
      const MESSAGE_READ_STORAGE_KEY = 'dsh-team:message-read-v1'
      const MESSAGE_READ_LIMIT = 3000
      const READ_DWELL_MS = 5000
      const messageReadStorage = (() => {
        try { return typeof window === 'undefined' ? null : window.localStorage } catch { return null }
      })()
      const messageReadState = (() => {
        try {
          const parsed = messageReadStorage === null ? null : JSON.parse(messageReadStorage.getItem(MESSAGE_READ_STORAGE_KEY) || 'null')
          return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
        } catch { return {} }
      })()
      const messageReadListeners = new Map()
      let messageReadSaveTimer = null
      // The reporter is installed by the api fragment, which owns the HTTP call.
      // Fragment code runs in file order, so these stay `var`: the api fragment
      // installs the reporter before this file has initialized its state.
      var messageReadReporter = null
      var pendingMessageReads = null
      var pendingMessageReadTimer = null
      function pendingReadSet() {
        if (pendingMessageReads === null) pendingMessageReads = new Set()
        return pendingMessageReads
      }
      function setMessageReadReporter(reporter) {
        messageReadReporter = reporter
        if (pendingMessageReads !== null && pendingMessageReads !== undefined && pendingMessageReads.size > 0) flushMessageReads()
      }
      function flushMessageReads() {
        pendingMessageReadTimer = null
        if (messageReadReporter === null || pendingMessageReads === null || pendingMessageReads === undefined || pendingMessageReads.size === 0) return
        const ids = [...pendingMessageReads]
        pendingMessageReads.clear()
        try { messageReadReporter(ids) } catch { /* the next snapshot re-syncs */ }
      }
      function persistMessageReads() {
        messageReadSaveTimer = null
        if (messageReadStorage === null) return
        try {
          const ids = Object.keys(messageReadState)
          if (ids.length > MESSAGE_READ_LIMIT) {
            ids.sort((left, right) => messageReadState[left] - messageReadState[right])
            for (const id of ids.slice(0, ids.length - MESSAGE_READ_LIMIT)) delete messageReadState[id]
          }
          messageReadStorage.setItem(MESSAGE_READ_STORAGE_KEY, JSON.stringify(messageReadState))
        } catch { /* quota or private mode: keep the in-memory state */ }
      }
      function isMessageRead(id) {
        return typeof messageReadState[id] === 'number'
      }
      function markMessageRead(id) {
        if (id === undefined || id === null || isMessageRead(id)) return
        messageReadState[id] = Date.now()
        if (messageReadSaveTimer === null && typeof window !== 'undefined') {
          messageReadSaveTimer = window.setTimeout(persistMessageReads, 400)
        }
        const listeners = messageReadListeners.get(id)
        if (listeners !== undefined) for (const listener of listeners) listener()
        pendingReadSet().add(id)
        if (pendingMessageReadTimer === null && typeof window !== 'undefined') {
          pendingMessageReadTimer = window.setTimeout(flushMessageReads, 600)
        }
      }

      /** Applies read marks reported by the Host, e.g. read from another browser. */
      function mergeMessageReadIds(ids) {
        if (!Array.isArray(ids) || ids.length === 0) return
        let changed = false
        for (const id of ids) {
          if (typeof id !== 'string' || isMessageRead(id)) continue
          messageReadState[id] = Date.now()
          changed = true
          const listeners = messageReadListeners.get(id)
          if (listeners !== undefined) for (const listener of listeners) listener()
        }
        if (changed) persistMessageReads()
      }
      function useMessageRead(id) {
        const [read, setRead] = React.useState(() => isMessageRead(id))
        React.useEffect(() => {
          if (isMessageRead(id)) { setRead(true); return undefined }
          setRead(false)
          let listeners = messageReadListeners.get(id)
          if (listeners === undefined) { listeners = new Set(); messageReadListeners.set(id, listeners) }
          const listener = () => setRead(true)
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
            if (listeners.size === 0) messageReadListeners.delete(id)
          }
        }, [id])
        return read
      }
      // One shared observer covers every message row. The dwell deadline is
      // tracked per message id instead of per DOM node: the feed re-renders
      // rows on every snapshot, so a node seen for a moment is replaced by an
      // equivalent one. A short grace period on leaving absorbs that remount
      // gap while still cancelling when the message really scrolls away.
      const MESSAGE_DWELL_GRACE_MS = 400
      const messageDwell = (() => {
        if (typeof IntersectionObserver !== 'function') return null
        const states = new Map()
        const observer = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            const id = entry.target.dataset.messageId
            if (id === undefined) continue
            const enough = entry.isIntersecting
              && entry.intersectionRect.height >= Math.min(entry.boundingClientRect.height, 200)
            const state = states.get(id) || { timer: null, cancel: null }
            if (enough) {
              if (state.cancel !== null) { window.clearTimeout(state.cancel); state.cancel = null }
              if (state.timer === null && !isMessageRead(id)) {
                state.timer = window.setTimeout(() => {
                  state.timer = null
                  states.delete(id)
                  markMessageRead(id)
                }, READ_DWELL_MS)
              }
              states.set(id, state)
            } else if (state.timer !== null && state.cancel === null) {
              state.cancel = window.setTimeout(() => {
                window.clearTimeout(state.timer)
                state.timer = null
                state.cancel = null
                states.delete(id)
              }, MESSAGE_DWELL_GRACE_MS)
              states.set(id, state)
            }
          }
        }, { threshold: [0, 0.1, 0.25, 0.5, 0.75, 1] })
        return { observer, states }
      })()
      function useMessageDwell(id) {
        const ref = React.useRef(null)
        React.useEffect(() => {
          const node = ref.current
          if (node === null || messageDwell === null || isMessageRead(id)) return undefined
          messageDwell.observer.observe(node)
          return () => messageDwell.observer.unobserve(node)
        }, [id])
        return ref
      }
      // Member bubble: the only always-on decoration is a small star when the
      // message is on the notepad. The click handler is what makes a long,
      // never-scrolled message readable-on-demand without waiting.
      function ReadableBubble({ id, className, style, children }) {
        const ref = useMessageDwell(id)
        return h('div', { ref, className, style, 'data-message-id': id, onClick: () => markMessageRead(id) }, children)
      }

      // Read state lives in the meta row as two characters: an unread reply is
      // easy to spot without a badge floating over the feed.
      function ReadStateText({ id, t }) {
        const read = useMessageRead(id)
        return h('span', {
          className: `mc-team-msg-read ${read ? 'is-read' : 'is-unread'}`,
          title: read ? t('chat.read') : t('chat.unread'),
          style: read ? styles.msgReadState : styles.msgReadStateUnread,
        }, read ? t('chat.read') : t('chat.unread'))
      }

      // A long message is clamped to a readable height with an expand toggle,
      // so the full text is available in the team feed instead of only in the
      // native Session. The clamp is measured after layout; the first render
      // is unclamped so scrollHeight reflects the real content height.
      const MESSAGE_COLLAPSE_HEIGHT = 320
      function CollapsibleMessageBody({ text, t, highlight }) {
        const [expanded, setExpanded] = React.useState(false)
        const [overflows, setOverflows] = React.useState(false)
        const ref = React.useRef(null)
        React.useLayoutEffect(() => {
          const node = ref.current
          if (node === null || expanded || overflows) return
          setOverflows(node.scrollHeight > MESSAGE_COLLAPSE_HEIGHT + 4)
        }, [text, expanded, overflows])
        // Keep the search destination visible when the highlight expires.
        React.useLayoutEffect(() => {
          if (overflows && highlight) setExpanded(true)
        }, [overflows, highlight])
        const clamped = overflows && !expanded
        // A rapid pair of taps also emits dblclick after the body has changed height.
        // Remember the click target so it cannot open the member's native Session.
        const toggled = React.useRef(false)
        const toggle = (event) => {
          event.stopPropagation()
          toggled.current = true
          setExpanded((value) => !value)
        }
        const guardDoubleClick = (event) => {
          if (toggled.current) event.stopPropagation()
        }
        const clickTail = (event) => {
          if (event.detail <= 1) toggled.current = false
          // An overlay here would intercept links and text selection.
          if (event.defaultPrevented || event.target.closest('a, button, img') || window.getSelection()?.isCollapsed === false) return
          const body = event.currentTarget
          // Paragraph margins and wrapped Markdown make three lines taller than 3 × line-height.
          // Count complete, non-overlapping lines from the visible edge, skipping enclosing boxes.
          const range = document.createRange()
          range.selectNodeContents(body)
          const rects = range.getClientRects()
          let top = body.getBoundingClientRect().bottom
          let lines = 0
          for (let i = rects.length - 1; i >= 0 && lines < 3; i -= 1) {
            const rect = rects[i]
            if (!rect.width || !rect.height || rect.bottom > top + 0.5) continue
            top = rect.top
            lines += 1
          }
          if (event.clientY >= Math.floor(top)) toggle(event)
        }
        return h(
          React.Fragment,
          null,
          h(
            'div',
            {
              ref,
              className: `mc-team-msg-text${expanded ? ' is-expanded' : clamped ? ' is-clamped' : ''}`,
              style: clamped ? { maxHeight: MESSAGE_COLLAPSE_HEIGHT, overflow: 'hidden' } : undefined,
              onClick: overflows ? clickTail : undefined,
              onDoubleClick: overflows ? guardDoubleClick : undefined,
            },
            renderMarkdown(text, highlight),
          ),
          overflows || expanded
            ? h('button', {
                type: 'button',
                className: 'mc-team-msg-expand',
                style: styles.msgExpand,
                'aria-expanded': expanded,
                onClick: toggle,
                onDoubleClick: guardDoubleClick,
              }, expanded ? t('chat.collapse') : t('chat.expand'))
            : null,
        )
      }

      /**
       * One conversation row (message, automation report, system notice or
       * date pill), memoized so a snapshot that does not touch this message
       * skips it entirely. Everything the row shows arrives as props; event
       * handlers are read from `api.current` at call time, so the row never
       * needs to re-render just because TeamPage recreated its closures.
       * See `feedRowPropsEqual` for what counts as a change.
       */
      const FeedRow = React.memo(function FeedRow(props) {
        const { item, api } = props
        const call = (name, ...args) => api.current?.[name]?.(...args)
        if (item.kind === 'date') return h('div', { style: styles.feedDateRow }, h('span', { style: styles.feedDatePill }, item.label))
        if (item.kind === 'system') {
          const systemStyle = item.message.error === true ? Object.assign({}, styles.systemPill, styles.systemPillError) : styles.systemPill
          return h('div', { style: styles.systemRow, 'data-message-id': item.message.id },
            h('span', { style: systemStyle, className: item.message.error === true ? 'mc-team-system-error' : undefined },
              h('time', { className: 'mc-team-msg-time' }, formatMessageTime(item.message.at)), ' · ',
              item.message.name ? `${item.message.name}: ` : '', ...mdMarked(item.message.text, props.highlight, item.key)))
        }
        if (item.kind === 'automation') {
          return h(
            'div',
            { style: styles.automationRow, className: 'mc-team-automation-row', 'data-message-id': item.message.id },
            h(
              'div',
              { style: styles.automationCard, className: 'mc-team-automation-card' },
              h(
                'div',
                { style: styles.automationHead },
                h('span', { style: styles.automationLabel }, item.author.name),
                h('time', { className: 'mc-team-msg-time' }, formatMessageTime(item.message.at)),
                item.author.target ? h('span', null, `→ @${item.author.target}`) : null,
              ),
              h('div', { style: styles.automationText, className: 'mc-team-automation-text' }, renderMarkdown(item.author.text, props.highlight)),
            ),
          )
        }
        const author = item.author
        const message = item.message
        const retracted = message.retracted === true
        // Always visible: the hover-only action bar is unavailable on touch.
        const retractButton = author.user === true && !retracted
          ? h('button', {
              type: 'button',
              style: Object.assign({}, styles.retractButton, { opacity: 1, border: `1px solid ${T.border}`, borderRadius: 999, padding: '0 6px', lineHeight: '15px', textDecoration: 'none', color: T.muted }),
              className: 'mc-team-retract-persistent',
              title: t('chat.retract'),
              onClick: (event) => { event.stopPropagation(); call('retract', message) },
            }, t('chat.retract'))
          : null
        const actionButton = (className, tip, icon, onClick, extraStyle) => h(
          'button',
          {
            key: className,
            type: 'button',
            style: Object.assign({}, styles.msgActionButton, extraStyle),
            className: `mc-team-msg-action ${className}`,
            'data-tip': tip,
            'aria-label': tip,
            onClick: (event) => {
              event.preventDefault()
              event.stopPropagation()
              onClick()
            },
          },
          icon,
        )
        const navButton = (direction, target) => {
          const tip = direction === 'up'
            ? t(author.user ? 'chat.navPreviousMine' : 'chat.navPreviousMember')
            : t(author.user ? 'chat.navNextMine' : 'chat.navNextMember')
          return h('button', {
            key: direction,
            type: 'button',
            className: `mc-team-msg-action mc-team-msg-nav-${direction}${target === null ? ' is-disabled' : ''}`,
            style: Object.assign({}, styles.msgNavButton, direction === 'up' ? styles.msgNavButtonUp : undefined, target === null ? styles.msgNavButtonDisabled : undefined),
            'data-tip': tip,
            'aria-label': tip,
            disabled: target === null,
            onClick: (event) => {
              event.preventDefault()
              event.stopPropagation()
              if (target !== null) call('navigate', target)
            },
          }, direction === 'up' ? '↑' : '↓')
        }
        const actions = []
        if (author.system !== true) {
          actions.push(h('div', { key: 'nav', className: 'mc-team-msg-nav', style: styles.msgNavGroup, 'aria-label': t('chat.navGroup') }, navButton('up', props.navPrev), navButton('down', props.navNext)))
          if (props.inThread !== true && props.thread === null) {
            actions.push(actionButton('mc-team-msg-thread', t('chat.threadStart'), h(ThreadIcon), () => call('openThread', item), { color: T.blue, borderColor: `color-mix(in srgb, ${T.blue} 40%, transparent)` }))
          }
          if (author.user !== true) actions.push(actionButton('mc-team-msg-context', t('chat.contextHint'), h(ContextIcon), () => call('openContext', message.id)))
          if (!retracted) {
            actions.push(actionButton(`mc-team-msg-copy${props.copied ? ' is-copied' : ''}`, props.copied ? t('chat.copied') : t('chat.copy'), props.copied ? h(CopiedIcon) : h(CopyIcon), () => call('copy', item), props.copied ? styles.msgActionButtonCopied : undefined))
            actions.push(actionButton('mc-team-msg-note', t('notepad.addWhole'), h('span', { style: { fontSize: 11, fontWeight: 700 } }, '记'), () => call('addNote', item)))
          }
          if (author.user !== true && props.nativeAvailable) actions.push(actionButton('mc-team-msg-native', t('chat.openNative'), h(NativeSessionIcon), () => call('openNative', item)))
        }
        const color = props.color
        const recipient = author.user ? author.target : author.recipient
        const toMe = !recipient && author.toUser === true
        const recipientLabel = recipient
          ? t('chat.delegatedTo', { name: recipient })
          : toMe
            ? t('chat.toMe')
            : (author.toAll === true ? t('chat.toAll') : null)
        return h(
          'div',
          {
            style: Object.assign({}, styles.msgRow, author.user ? styles.msgRowUser : undefined),
            className: `mc-team-msg-row${author.user ? ' is-user' : ''}${author.system !== true && author.user !== true ? ' is-member-message' : ''}${props.focused ? ' is-conversation-target' : ''}`,
            'data-message-id': message.id,
            'data-user-message': author.user ? 'true' : undefined,
            onClick: (event) => call('clickRow', item, event),
            onDoubleClick: (event) => call('doubleClickRow', item, event),
            onMouseUp: (event) => call('captureNoteSelection', item, event),
          },
          item.start
            ? h('span', { style: Object.assign({}, styles.avatar, author.user ? styles.userAvatar : { background: color }) }, initialOf(author.name))
            : h('span', { style: styles.avatarSpacer }),
          h(
            'div',
            { style: Object.assign({}, styles.msgBody, author.user ? styles.msgBodyUser : undefined) },
            h(
              'div',
              { className: 'mc-team-msg-meta', style: Object.assign({}, styles.msgMeta, author.user ? styles.msgMetaUser : undefined) },
              item.start ? h('span', { style: styles.msgName, className: 'mc-team-msg-name', title: author.name }, author.name) : null,
              item.start && author.roleLabel ? h('span', { style: styles.msgRole }, author.roleLabel) : null,
              recipientLabel ? h('span', {
                className: `mc-team-msg-recipient mc-team-msg-target${toMe ? ' is-to-me' : ''}`,
                style: Object.assign({}, styles.msgRecipient, toMe ? styles.msgRecipientMe : undefined),
                title: recipientLabel,
              }, recipientLabel) : null,
              h('time', { style: styles.msgTime, className: 'mc-team-msg-time' }, formatMessageTime(message.at)),
              author.user || author.system || retracted ? null : h(ReadStateText, { id: message.id, t }),
              item.noted === true
                ? h('span', { key: 'note', className: 'mc-team-msg-star', title: t('notepad.starred'), 'aria-label': t('notepad.starred'), style: styles.msgStar }, '★')
                : null,
              retractButton,
            ),
            h(
              'div',
              { style: Object.assign({}, styles.msgBubbleGroup, author.user ? styles.msgBubbleGroupUser : undefined) },
              h(
                author.user || author.system || retracted ? 'div' : ReadableBubble,
                {
                  className: 'mc-team-msg-bubble',
                  id: message.id,
                  style: Object.assign(
                    {},
                    styles.msgBubble,
                    author.user ? styles.msgBubbleUser : undefined,
                    !author.user && !author.system ? Object.assign({}, styles.msgBubbleMember, { borderLeftColor: color }) : undefined,
                    retracted ? styles.retractedBubble : undefined,
                  ),
                },
                retracted ? t('chat.retracted') : h(CollapsibleMessageBody, { text: documentLinks.rewrite(item.text, props.teamId, props.sessionId, document.baseURI), t, highlight: props.highlight }),
              ),
              // The badge lives beside the bubble, not beside the wider meta
              // row, so its distance follows the bubble's left edge.
              author.user && !retracted && props.delivery !== null
                ? h('span', { key: 'delivery', style: styles.msgDeliverySide, className: 'mc-team-msg-delivery-side' }, renderDeliveryBadge(props.delivery))
                : null,
            ),
            props.inThread !== true && props.thread !== null ? renderThreadChip(props.thread, () => call('openThread', item)) : null,
          ),
          actions.length > 0
            ? h(
                'div',
                {
                  className: `mc-team-msg-actions${author.user ? ' is-user' : ''}`,
                  style: Object.assign({}, styles.msgActions, author.user ? styles.msgActionsUser : undefined),
                  onMouseEnter: () => call('cancelHideActions'),
                  onMouseLeave: () => call('scheduleHideActions'),
                },
                ...actions,
              )
            : null,
        )
      }, feedRowPropsEqual)

      // `api` is a stable ref and deliberately ignored. A message object is
      // reference-stable across snapshots (see reuseUnchanged), so comparing it
      // by identity covers text, delivery and retraction changes.
      function feedRowPropsEqual(previous, next) {
        for (const key of Object.keys(next)) {
          if (key === 'api' || key === 'item') continue
          if (key === 'delivery') {
            if ((previous.delivery?.key ?? null) !== (next.delivery?.key ?? null)) return false
            continue
          }
          if (previous[key] !== next[key]) return false
        }
        const a = previous.item
        const b = next.item
        if (a === b) return true
        if (a.kind !== b.kind || a.message !== b.message || a.label !== b.label || a.start !== b.start || a.text !== b.text) return false
        if ((a.noted === true) !== (b.noted === true)) return false
        const x = a.author
        const y = b.author
        if (x === y) return true
        if (x === undefined || y === undefined) return false
        return x.name === y.name && x.roleLabel === y.roleLabel && x.target === y.target && x.recipient === y.recipient
          && (x.toUser === true) === (y.toUser === true) && (x.toAll === true) === (y.toAll === true)
          && x.delegated === y.delegated && x.user === y.user && x.system === y.system && x.text === y.text
          && (x.member?.id ?? null) === (y.member?.id ?? null)
      }

      /**
       * Delivery state of one user message reduced to display values, so a row
       * re-renders only when the visible badge would change.
       */
      function deliverySummary(message, memberName) {
        if (message?.role !== 'user' || message.name !== 'user' || message.retracted === true) return null
        const delivery = message.delivery ?? (typeof message.memberId === 'string' && message.memberId !== ''
          ? { memberIds: [message.memberId], failedIds: [], at: message.at }
          : null)
        if (delivery === null || delivery === undefined || typeof delivery !== 'object') return null
        const delivered = arrayOf(delivery.memberIds).filter((id) => typeof id === 'string')
        const failed = arrayOf(delivery.failedIds).filter((id) => typeof id === 'string')
        const pending = arrayOf(delivery.pendingIds).filter((id) => typeof id === 'string')
        const names = delivered.map(memberName).filter(Boolean)
        const failureText = failed.map(memberName).filter(Boolean).join('、')
        if (names.length === 0 && pending.length > 0) {
          return { key: `pending:${pending.length}`, state: 'pending', label: t('chat.deliveryPending'), title: t('chat.deliveryPending') }
        }
        if (names.length === 0) {
          const title = `${t('chat.deliveryFailed')}${failureText === '' ? '' : `：${failureText}`}`
          return { key: `failed:${title}`, state: 'failed', label: t('chat.deliveryFailed'), title }
        }
        const deliveredLabel = names.length === 1 ? t('chat.deliveredTo', { name: names[0] }) : t('chat.deliveredToMany', { n: names.length })
        const label = pending.length > 0 ? `${deliveredLabel} · ${t('chat.deliveryPendingCount', { n: pending.length })}` : deliveredLabel
        const steered = arrayOf(delivery.steeredIds).some((id) => delivered.includes(id))
        const title = `${t('chat.deliveredHint')}${steered ? ` · ${t('chat.steered')}` : ''}${failureText === '' ? '' : ` · ${failed.length} ${t('chat.deliveryNotDelivered')}`}`
        return { key: `ok:${label}:${title}`, state: failed.length > 0 ? 'partial' : pending.length > 0 ? 'pending-partial' : 'ok', label, title }
      }

      function renderDeliveryBadge(summary) {
        const warn = summary.state === 'failed' || summary.state === 'partial'
        return h(
          'span',
          {
            style: Object.assign({}, styles.msgDelivery, warn ? styles.msgDeliveryWarn : undefined, summary.state === 'pending' ? styles.msgDeliveryPending : undefined),
            className: `mc-team-msg-delivery${summary.state === 'failed' ? ' is-failed' : ''}${summary.state === 'pending' ? ' is-pending' : ''}`,
            title: summary.title,
          },
          summary.state === 'pending' ? null : h(DeliveryIcon),
          h('span', null, summary.label),
        )
      }

      function renderThreadChip(thread, onOpen) {
        const count = Number(thread.replyCount) || 0
        const title = `${t('chat.threadOpen')} · ${pluralText(t, 'chat.threadMessages', thread.messageCount ?? 0)}`
        return h(
          'button',
          {
            type: 'button',
            style: styles.threadChip,
            className: 'mc-team-msg-thread-chip',
            title,
            'aria-label': title,
            onClick: (event) => {
              event.preventDefault()
              event.stopPropagation()
              onOpen()
            },
          },
          h(ThreadIcon),
          h('span', null, t('chat.threadChip')),
          count > 0 ? h('span', { style: styles.threadChipCount }, String(count)) : null,
        )
      }
