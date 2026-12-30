    const React = require('react')
    const NS = 'team'
    const API_PREFIX = 'team/api'
    const h = React.createElement
    // Survive TeamPage unmounts when the DSH shell switches to another native
    // Session and back. Keyed by team/session/thread, not by component lifetime.
    const teamFeedPositions = new Map()
    const teamThreadMemory = new Map()
    // Persist the last observed running state across TeamPage unmounts so a
    // completion that happens while another native Session is open still shows
    // its check mark when the user returns.
    const teamMemberRunStates = new Map()
    // Survive TeamPage unmounts when a member's native Session replaces the
    // team view; the user returns to the same session, thread and scroll.
    const teamWindowMemory = new Map()

    function readPanelWidth(key, fallback) {
      try {
        const value = Number(window.localStorage?.getItem(key))
        return Number.isFinite(value) && value > 0 ? value : fallback
      } catch {
        return fallback
      }
    }
    const FORM_DRAFT_PREFIX = 'dsh-team:form-draft:'

    /** Unsent form text is keyed by team and entity, never by component lifetime. */
    function readFormDraft(key) {
      if (typeof key !== 'string' || key === '') return undefined
      try {
        const raw = window.localStorage?.getItem(`${FORM_DRAFT_PREFIX}${key}`)
        if (typeof raw !== 'string' || raw === '') return undefined
        return JSON.parse(raw)
      } catch {
        return undefined
      }
    }

    function writeFormDraft(key, value) {
      if (typeof key !== 'string' || key === '') return
      try {
        const fullKey = `${FORM_DRAFT_PREFIX}${key}`
        const encoded = JSON.stringify(value)
        if (window.localStorage?.getItem(fullKey) === encoded) return
        window.localStorage?.setItem(fullKey, encoded)
      } catch { /* storage can be unavailable */ }
    }

    function clearFormDraft(key) {
      if (typeof key !== 'string' || key === '') return
      try {
        window.localStorage?.removeItem(`${FORM_DRAFT_PREFIX}${key}`)
      } catch { /* storage can be unavailable */ }
    }

    function sameDraftValue(a, b) {
      return JSON.stringify(a) === JSON.stringify(b)
    }

    function defaultLeftWidth() {
      return typeof window !== 'undefined' && window.innerWidth < 1440 ? 236 : 272
    }
    function defaultRightWidth() {
      return typeof window !== 'undefined' && window.innerWidth < 1440 ? 300 : 332
    }
