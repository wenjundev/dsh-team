      // ---- right panel navigation stack ----
      //
      // The right panel shows one stack of entries:
      //   { kind: 'overview' }                                 (root)
      //   { kind: 'member', memberId, tab, locateAt?, seq }    tab: progress | profile | sessions
      //   { kind: 'task', taskId }                             taskId null = new task draft
      //   { kind: 'session' } | { kind: 'team' }
      // Opening an object of the kind already on top replaces it, so hopping
      // between members does not grow an endless ← trail; any other open pushes.
      const RIGHT_ROOT = Object.freeze({ kind: 'overview' })
      const RIGHT_STACK_LIMIT = 6

      function sameRightObject(left, right) {
        if (left === undefined || right === undefined || left.kind !== right.kind) return false
        if (left.kind === 'member') return left.memberId === right.memberId
        if (left.kind === 'task') return left.taskId === right.taskId
        return true
      }

      /**
       * `setCollapsed(bool)` owns visibility; `isDirty(entry)` reports unsaved
       * editor changes so implicit navigation (feed click, composer focus)
       * never swallows a half-edited form.
       */
      function useRightStack({ setCollapsed, isDirty }) {
        const [stack, setStack] = React.useState([RIGHT_ROOT])
        const stackRef = React.useRef(stack)
        stackRef.current = stack
        const optionsRef = React.useRef({ setCollapsed, isDirty })
        optionsRef.current = { setCollapsed, isDirty }
        const seqRef = React.useRef(0)
        const openedAtRef = React.useRef(0)

        const api = React.useMemo(() => {
          const commit = (next) => {
            const trimmed = next.length > RIGHT_STACK_LIMIT ? [RIGHT_ROOT, ...next.slice(next.length - RIGHT_STACK_LIMIT + 1)] : next
            stackRef.current = trimmed
            setStack(trimmed)
          }
          const reveal = () => optionsRef.current.setCollapsed(false)
          const open = (entry, options = {}) => {
            const current = stackRef.current
            const top = current[current.length - 1]
            let next
            if (sameRightObject(top, entry) || (top.kind === entry.kind && top.kind !== 'overview')) {
              next = [...current.slice(0, -1), Object.assign({}, top, entry)]
            } else {
              next = [...current, entry]
            }
            commit(next)
            openedAtRef.current = Date.now()
            if (options.reveal !== false) reveal()
          }
          const self = {
            openMember(memberId, tab = 'progress', options = {}) {
              if (typeof memberId !== 'string' || memberId === '') return
              seqRef.current += 1
              const locateAt = Number.isFinite(options.locateAt) ? options.locateAt : null
              open({ kind: 'member', memberId, tab, locateAt, seq: seqRef.current }, options)
            },
            setMemberTab(tab) {
              const current = stackRef.current
              const top = current[current.length - 1]
              if (top.kind !== 'member' || top.tab === tab) return
              commit([...current.slice(0, -1), Object.assign({}, top, { tab, locateAt: null })])
            },
            openTask(taskId, options = {}) { open({ kind: 'task', taskId: typeof taskId === 'string' ? taskId : null, status: options.status ?? null }, options) },
            openSession(options = {}) { open({ kind: 'session' }, options) },
            openTeam(options = {}) { open({ kind: 'team' }, options) },
            back() {
              const current = stackRef.current
              if (current.length <= 1) { optionsRef.current.setCollapsed(true); return }
              commit(current.slice(0, -1))
            },
            /** Pop the top entry (of `kind`, when given) without ever collapsing. */
            leave(kind = null) {
              const current = stackRef.current
              const top = current[current.length - 1]
              if (current.length <= 1 || (kind !== null && top.kind !== kind)) return
              commit(current.slice(0, -1))
            },
            close() { optionsRef.current.setCollapsed(true) },
            /**
             * Implicit navigation (feed click, composer focus). With
             * `onlyIfClean` it stops at the first entry holding unsaved edits,
             * and it ignores the focus/click that belongs to an explicit open
             * made a moment ago (a member message click also focuses the
             * composer to insert the @mention).
             */
            resetToRoot(options = {}) {
              const current = stackRef.current
              if (current.length === 1 && current[0].kind === 'overview') return true
              if (options.onlyIfClean === true) {
                if (Date.now() - openedAtRef.current < 600) return false
                const dirtyIndex = current.findIndex((entry) => optionsRef.current.isDirty(entry) === true)
                if (dirtyIndex === current.length - 1) return false
                if (dirtyIndex > 0) { commit(current.slice(0, dirtyIndex + 1)); return false }
              }
              commit([RIGHT_ROOT])
              return true
            },
            /** Remove every entry of one kind (legacy "close that editor" callers). */
            drop(kind, predicate = null) {
              const current = stackRef.current
              const next = current.filter((entry) => entry.kind === 'overview' || entry.kind !== kind || (predicate !== null && !predicate(entry)))
              if (next.length === current.length) return
              commit(next.length === 0 ? [RIGHT_ROOT] : next)
            },
          }
          return self
        }, [])

        const top = stack[stack.length - 1]
        return Object.assign({ stack, top, depth: stack.length }, api)
      }

      /** Per-action pending flags replace the page-wide busy lock for right panel actions. */
      function usePendingActions(setNotice) {
        const [pending, setPending] = React.useState({})
        const noticeRef = React.useRef(setNotice)
        noticeRef.current = setNotice
        const perform = React.useCallback(async (key, task, options = {}) => {
          setPending((current) => Object.assign({}, current, { [key]: true }))
          try {
            const response = await task()
            if (response?.state) applyResponse(response)
            else if (options.refresh !== false) void refresh()
            return response ?? {}
          } catch (error) {
            if (options.quietUnknown === true && isUnknownActionError(error)) throw error
            const text = isUnknownActionError(error) ? t('right.hostTooOld') : t('common.error', { error: errorText(error) })
            noticeRef.current?.({ kind: 'error', text })
            return null
          } finally {
            setPending((current) => {
              if (current[key] !== true) return current
              const next = Object.assign({}, current)
              delete next[key]
              return next
            })
          }
        }, [])
        return [pending, perform]
      }
