
      /**
       * Native-session send-button takeover.
       *
       * A stopped or failed native turn has no explicit retry affordance in the
       * shipped composer. While the draft is empty this entry hides the normal
       * send button and renders the same primary action as Resume; typing any
       * text removes the takeover and the native Send button returns. Resume is
       * sent through the Host's native resume action, which continues the
       * interrupted turn without adding a user bubble.
       */
      function NativeResumeSend(props) {
        const sessionId = props?.sessionId
        const draft = props?.useInput?.((state) => state.draft) ?? ''
        const queueLength = props?.useInput?.((state) => (Array.isArray(state?.queue) ? state.queue.length : 0)) ?? 0
        const running = props?.useSession?.((state) => state.running) ?? false
        const [resumable, setResumable] = React.useState(false)
        const [busy, setBusy] = React.useState(false)
        // DSH 0.4 renders its own primary Resume-Queue button when the input
        // queue is non-empty; yield the slot to avoid conflicting controls.
        const active = resumable && !running && draft.trim() === '' && queueLength === 0
        React.useEffect(() => {
          if (sessionId === undefined || sessionId === null) return undefined
          let cancelled = false
          const check = () => {
            void actions.nativeResumeState(sessionId).then((state) => {
              if (!cancelled) setResumable(state?.resumable === true)
            }).catch(() => { if (!cancelled) setResumable(false) })
          }
          check()
          // A stopped/failed turn has no status transition after it settles, so
          // poll only while the Session is idle and the draft is empty.
          if (running || draft.trim() !== '') return () => { cancelled = true }
          const timer = setInterval(check, 1500)
          timer.unref?.()
          return () => {
            cancelled = true
            clearInterval(timer)
          }
        }, [sessionId, running, draft.trim()])
        React.useEffect(() => {
          if (typeof document === 'undefined') return undefined
          const id = 'mc-team-native-resume-style'
          if (document.getElementById(id) === null) {
            const style = document.createElement('style')
            style.id = id
            style.textContent = '.dsh-native-resume-ready button[aria-label="发送消息"], .dsh-native-resume-ready button[aria-label="Send message"] { display: none !important; } .mc-team-root input:focus-visible, .mc-team-root textarea:focus-visible, .mc-team-root button:focus-visible, .mc-team-root [role="button"]:focus-visible { outline: 2px solid color-mix(in srgb, #4176e6 62%, transparent) !important; outline-offset: 1px; } .mc-team-msg-row .mc-team-retract { opacity: 0; transition: opacity .12s; } .mc-team-msg-row:hover .mc-team-retract, .mc-team-msg-row:focus-within .mc-team-retract { opacity: 1; } .mc-team-left-task .mc-team-left-task-delete { opacity: 0; transition: opacity .12s; } .mc-team-left-task:hover .mc-team-left-task-delete, .mc-team-left-task:focus-within .mc-team-left-task-delete { opacity: 1; }' + ' .mc-team-root :is(input, textarea, button, select, a, [tabindex], [role="button"]):focus:not(:focus-visible) { outline: none !important; } .mc-team-participant-chip, .mc-team-participant-chip:focus, .mc-team-participant-chip:focus-visible { outline: none !important; box-shadow: none !important; }'
            document.head.appendChild(style)
          }
          return undefined
        }, [])
        React.useEffect(() => {
          if (typeof document === 'undefined') return undefined
          if (active) document.body.classList.add('dsh-native-resume-ready')
          else document.body.classList.remove('dsh-native-resume-ready')
          return () => document.body.classList.remove('dsh-native-resume-ready')
        }, [active])
        if (!active) return null
        const resume = () => {
          if (busy) return
          setBusy(true)
          void actions.nativeResume(sessionId).then(() => {
            setResumable(false)
            setBusy(false)
          }).catch(() => setBusy(false))
        }
        return h(
          'button',
          {
            type: 'button',
            className: 'mc-team-native-resume',
            title: t('native.resume'),
            'aria-label': t('native.resume'),
            style: {
              border: 'none',
              borderRadius: 999,
              background: 'var(--dsw-alias-button-info-fill, #4176e6)',
              color: '#fff',
              cursor: busy ? 'progress' : 'pointer',
              fontSize: 12,
              lineHeight: '20px',
              padding: '4px 10px',
              marginRight: 8,
              opacity: busy ? 0.65 : 1,
            },
            onMouseDown: (event) => event.preventDefault(),
            onClick: resume,
          },
          busy ? t('chat.resuming') : t('native.resume'),
        )
      }

      let globalTerminalOpener = null
