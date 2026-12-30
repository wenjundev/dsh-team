    // Icons live at module scope: a component defined inside TeamPage is a new
    // type on every render, so React would rebuild every SVG on every snapshot.
    function ThreadIcon() {
      return h(
        'svg',
        { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M2.5 3.5h9a1.5 1.5 0 0 1 1.5 1.5v3.5a1.5 1.5 0 0 1-1.5 1.5H8l-3 2v-2H2.5A1.5 1.5 0 0 1 1 8.5V5a1.5 1.5 0 0 1 1.5-1.5Z',
          stroke: 'currentColor',
          strokeWidth: 1.35,
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M5 6.2h5.2M8 4.8l2.2 1.4L8 7.6',
          stroke: 'currentColor',
          strokeWidth: 1.35,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function SearchIcon() {
      return h(
        'svg',
        { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('circle', { cx: 6.8, cy: 6.8, r: 4.3, stroke: 'currentColor', strokeWidth: 1.4 }),
        h('path', { d: 'm10.1 10.1 3.4 3.4', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
      )
    }

    function ContextIcon() {
      return h(
        'svg',
        { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('rect', { x: 3, y: 6.2, width: 10, height: 3.6, rx: 1.8, stroke: 'currentColor', strokeWidth: 1.25 }),
        h('path', {
          d: 'M8 1.8v2.6M8 11.6v2.6M6.3 3.5 8 1.8l1.7 1.7M6.3 12.5 8 14.2l1.7-1.7',
          stroke: 'currentColor',
          strokeWidth: 1.25,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function CopyIcon() {
      return h(
        'svg',
        { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('rect', { x: 5, y: 5, width: 8.5, height: 8.5, rx: 1.5, stroke: 'currentColor', strokeWidth: 1.25 }),
        h('path', { d: 'M3 10.5V3.5A1.5 1.5 0 0 1 4.5 2H11', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round' }),
      )
    }

    function CopiedIcon() {
      return h(
        'svg',
        { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('path', { d: 'm3 8.3 3 3L13 4.8', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      )
    }

    function DeliveryIcon() {
      return h(
        'svg',
        { width: 10, height: 10, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('path', { d: 'm3 8.3 3 3L13 4.8', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      )
    }

    function NativeSessionIcon() {
      return h(
        'svg',
        { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('path', { d: 'M6 2.5h7.5V10', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { d: 'M13.2 2.8 6.8 9.2', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { d: 'M4 4.5H2.8v8.7h8.7V12', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      )
    }

    function DocsIcon(props) {
      const size = props?.size ?? 13
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('path', { d: 'M3.4 1.9h5.3l3.9 3.9v8.3a.6.6 0 0 1-.6.6H4a.6.6 0 0 1-.6-.6V2.5a.6.6 0 0 1 .6-.6Z', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }),
        h('path', { d: 'M8.7 2v3.8h3.8', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }),
        h('path', { d: 'M5.5 8.2h5M5.5 10.5h5', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }),
      )
    }
