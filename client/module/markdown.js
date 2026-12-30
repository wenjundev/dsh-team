    function mdHref(value) {
      const text = String(value ?? '').trim()
      if (text === '') return undefined
      if (text.startsWith('#')) return text
      return MD_SAFE_HREF.test(text) ? text : undefined
    }

    function mdSplitRow(line) {
      let text = line.trim()
      if (text.startsWith('|')) text = text.slice(1)
      if (text.endsWith('|')) text = text.slice(0, -1)
      const cells = []
      let cell = ''
      for (let index = 0; index < text.length; index += 1) {
        if (text[index] === '\\' && text[index + 1] === '|') {
          cell += '|'
          index += 1
        } else if (text[index] === '|') {
          cells.push(cell.trim())
          cell = ''
        } else {
          cell += text[index]
        }
      }
      cells.push(cell.trim())
      return cells
    }

    function mdTableAlignments(line) {
      if (!line.includes('|')) return undefined
      const cells = mdSplitRow(line)
      if (cells.length === 0) return undefined
      const alignments = []
      for (const cell of cells) {
        if (!/^:?-{2,}:?$/u.test(cell)) return undefined
        if (cell.startsWith(':') && cell.endsWith(':')) alignments.push('center')
        else if (cell.endsWith(':')) alignments.push('right')
        else alignments.push('left')
      }
      return alignments
    }

    /** Split plain text on every occurrence of `query` and wrap the hits in marks. */
    function mdMarked(text, query, keyBase) {
      const value = String(text ?? '')
      const needle = String(query ?? '').toLowerCase()
      if (needle === '' || value === '') return [value]
      const lower = value.toLowerCase()
      const nodes = []
      let index = 0
      let serial = 0
      while (index < value.length) {
        const found = lower.indexOf(needle, index)
        if (found < 0) {
          nodes.push(value.slice(index))
          break
        }
        if (found > index) nodes.push(value.slice(index, found))
        nodes.push(h('mark', {
          key: `${keyBase}-hit-${serial++}`, className: 'mc-team-search-hit', style: styles.mdSearchHit,
        }, value.slice(found, found + needle.length)))
        index = found + needle.length
      }
      return nodes
    }

    /** Render one line of inline Markdown as React children. */
    function mdInline(text, prefix, highlight) {
      const nodes = []
      let index = 0
      let serial = 0
      let textBuffer = ''
      const nextKey = () => `${prefix}-${serial++}`
      const flushText = () => {
        if (textBuffer !== '') {
          nodes.push(...mdMarked(textBuffer, highlight, nextKey()))
          textBuffer = ''
        }
      }
      const source = String(text ?? '')
      // CommonMark forbids `_` emphasis next to word characters, which keeps
      // path/identifier underscores literal instead of turning them into markup.
      const wordChar = (value) => value !== '' && /[\p{L}\p{N}]/u.test(value)
      // An intraword run such as `foo__bar__` must not start emphasis at its
      // second underscore either, so look through the preceding underscore.
      const wordBefore = (position) => wordChar(source[position - 1] ?? '')
        || (source[position - 1] === '_' && wordChar(source[position - 2] ?? ''))
      while (index < source.length) {
        const rest = source.slice(index)
        let match
        if (rest[0] === '\\' && index + 1 < source.length) {
          // Only Markdown punctuation consumes the backslash. Windows paths and
          // other literal backslashes must survive (`C:\foo` must not become
          // `C:foo`).
          const escaped = source[index + 1]
          if (/[\\`*_{}\[\]()#+\-.!|~<>]/u.test(escaped)) {
            textBuffer += escaped
            index += 2
          } else {
            textBuffer += '\\'
            index += 1
          }
          continue
        }
        if ((match = /^`([^`\n]+)`/u.exec(rest)) !== null) {
          flushText()
          nodes.push(h('code', { key: nextKey(), style: styles.mdCode }, ...mdMarked(match[1], highlight, nextKey())))
          index += match[0].length
          continue
        }
        if ((match = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/u.exec(rest)) !== null) {
          flushText()
          const href = MD_SAFE_IMAGE.test(match[2].trim()) ? match[2].trim() : undefined
          if (href === undefined) {
            nodes.push(match[1] === '' ? match[2] : match[1])
          } else {
            nodes.push(h('img', { key: nextKey(), src: href, alt: match[1], style: styles.mdImage, loading: 'lazy' }))
          }
          index += match[0].length
          continue
        }
        if ((match = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/u.exec(rest)) !== null) {
          flushText()
          const href = mdHref(match[2])
          const label = mdInline(match[1], nextKey(), highlight)
          if (href === undefined) nodes.push(...label)
          else nodes.push(h('a', { key: nextKey(), href, target: '_blank', rel: 'noreferrer noopener', style: styles.mdLink }, label))
          index += match[0].length
          continue
        }
        if ((match = /^\*\*(?=\S)([\s\S]*?\S)\*\*/u.exec(rest)) !== null) {
          flushText()
          nodes.push(h('strong', { key: nextKey() }, mdInline(match[1], nextKey(), highlight)))
          index += match[0].length
          continue
        }
        // Underscores inside paths and identifiers (`agent_runtime/...`) must
        // stay literal. Following CommonMark, `_` emphasis cannot open or close
        // next to a word character, so intraword underscores never disappear.
        if (!wordBefore(index) && (match = /^__(?=\S)([\s\S]*?\S)__/u.exec(rest)) !== null && !wordChar(source[index + match[0].length] ?? '')) {
          flushText()
          nodes.push(h('strong', { key: nextKey() }, mdInline(match[1], nextKey(), highlight)))
          index += match[0].length
          continue
        }
        if ((match = /^~~(?=\S)([\s\S]*?\S)~~/u.exec(rest)) !== null) {
          flushText()
          nodes.push(h('del', { key: nextKey() }, mdInline(match[1], nextKey(), highlight)))
          index += match[0].length
          continue
        }
        if ((match = /^\*(?=\S)([^*\n]*?\S)\*/u.exec(rest)) !== null) {
          flushText()
          nodes.push(h('em', { key: nextKey() }, mdInline(match[1], nextKey(), highlight)))
          index += match[0].length
          continue
        }
        if (!wordBefore(index) && (match = /^_(?=\S)([^_\n]*?\S)_/u.exec(rest)) !== null && !wordChar(source[index + match[0].length] ?? '')) {
          flushText()
          nodes.push(h('em', { key: nextKey() }, mdInline(match[1], nextKey(), highlight)))
          index += match[0].length
          continue
        }
        if ((match = /^(https?:\/\/[^\s<>()]+)/u.exec(rest)) !== null) {
          flushText()
          const href = match[1]
          nodes.push(h('a', { key: nextKey(), href, target: '_blank', rel: 'noreferrer noopener', style: styles.mdLink }, href))
          index += match[0].length
          continue
        }
        textBuffer += source[index]
        index += 1
      }
      flushText()
      return nodes
    }

    const MD_HEADING_STYLES = {
      1: { fontSize: '1.32em', margin: '0.75em 0 0.35em', fontWeight: 650 },
      2: { fontSize: '1.2em', margin: '0.7em 0 0.3em', fontWeight: 650 },
      3: { fontSize: '1.1em', margin: '0.65em 0 0.25em', fontWeight: 650 },
      4: { fontSize: '1em', margin: '0.6em 0 0.2em', fontWeight: 650 },
      5: { fontSize: '0.95em', margin: '0.55em 0 0.2em', fontWeight: 650 },
      6: { fontSize: '0.9em', margin: '0.5em 0 0.2em', fontWeight: 650, color: T.muted },
    }

    function mdIsBlockStart(line) {
      return /^\s*(?:```|~~~|#{1,6}\s|>|(?:[-*+]|\d{1,9}[.)])\s+|(?:---+|\*\*\*+|___+)\s*$)/u.test(line) || line.includes('|')
    }

    /** Parse one table starting at `start`; undefined when this is not a table. */
    function mdTableAt(lines, start, highlight) {
      if (start + 1 >= lines.length) return undefined
      const header = mdSplitRow(lines[start])
      const alignments = mdTableAlignments(lines[start + 1])
      if (alignments === undefined || header.length !== alignments.length) return undefined
      const rows = []
      let index = start + 2
      while (index < lines.length && lines[index].trim() !== '' && lines[index].includes('|')) {
        rows.push(mdSplitRow(lines[index]))
        index += 1
      }
      const body = rows.map((row, rowIndex) => h(
        'tr',
        { key: `row-${rowIndex}` },
        header.map((_, cellIndex) => h(
          'td',
          { key: `cell-${cellIndex}`, style: Object.assign({}, styles.mdTd, { textAlign: alignments[cellIndex] }) },
          ...mdInline(row[cellIndex] ?? '', `td-${rowIndex}-${cellIndex}`, highlight),
        )),
      ))
      const node = h(
        'div',
        { key: `table-${start}`, style: styles.mdTableWrap, className: 'mc-team-md-table' },
        h(
          'table',
          { style: styles.mdTable },
          h('thead', null, h('tr', null, header.map((cell, column) => h('th', { key: `th-${column}`, style: Object.assign({}, styles.mdTh, { textAlign: alignments[column] }) }, ...mdInline(cell, `th-${column}`, highlight))))),
          h('tbody', null, ...body),
        ),
      )
      return { node, next: index }
    }

    /** Render one nesting level of a parsed Markdown list and its child lists. */
    function buildMdList(items, startIndex, baseIndent, keyPrefix, highlight) {
      const first = items[startIndex]
      const ordered = first.ordered
      const listKey = `${keyPrefix}-${startIndex}`
      const children = []
      let index = startIndex
      while (index < items.length) {
        const item = items[index]
        if (item.indent !== baseIndent || item.ordered !== ordered) break
        const itemKey = `${listKey}-${index}`
        const content = []
        if (item.task !== undefined) {
          content.push(h('input', { key: `${itemKey}-task`, type: 'checkbox', checked: item.task, readOnly: true, style: { marginRight: 5, verticalAlign: 'middle' } }))
        }
        content.push(...mdInline(item.text, itemKey, highlight))
        index += 1
        // A deeper following line belongs inside this <li>, not in the same
        // numbered list; otherwise nested bullets would continue the outer
        // numbering.
        if (index < items.length && items[index].indent > baseIndent) {
          const child = buildMdList(items, index, items[index].indent, itemKey, highlight)
          content.push(child.node)
          index = child.next
        }
        children.push(h(
          'li',
          {
            key: itemKey,
            style: styles.mdLi,
            'data-copy-prefix': item.prefix,
            value: item.ordered ? item.number : undefined,
          },
          ...content,
        ))
      }
      return {
        node: h(
          ordered ? 'ol' : 'ul',
          {
            key: listKey,
            style: ordered ? styles.mdOl : styles.mdUl,
            className: 'mc-team-md-list',
            start: ordered ? first.number : undefined,
          },
          ...children,
        ),
        next: index,
      }
    }

    /** Parse one list starting at `start`; undefined when this is not a list. */
    function mdListAt(lines, start, highlight) {
      const pattern = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/u
      if (!pattern.test(lines[start])) return undefined
      const items = []
      let index = start
      while (index < lines.length) {
        const match = pattern.exec(lines[index])
        if (match === null) break
        const ordered = /\d/u.test(match[2])
        const numberMatch = ordered ? /^(\d{1,9})/u.exec(match[2]) : null
        const task = /^\[([ xX])\]\s+(.*)$/u.exec(match[3])
        const text = task === null ? match[3] : task[2]
        items.push({
          prefix: match[0].slice(0, match[0].length - text.length),
          indent: Math.min(8, Math.floor(match[1].replace(/\t/gu, '    ').length / 2)),
          ordered,
          number: numberMatch === null ? null : Number(numberMatch[1]),
          task: task === null ? undefined : task[1].toLowerCase() === 'x',
          text,
        })
        index += 1
      }
      const list = buildMdList(items, 0, items[0].indent, `list-${start}`, highlight)
      return { node: list.node, next: start + list.next }
    }

    /**
     * Collapse Markdown blocks into one inline line for compact list rows.
     * Full block rendering would turn a preview into headings and code boxes;
     * the list only needs emphasis, code and link labels.
     */
    function compactMarkdownText(text) {
      let value = String(text ?? '').replace(/\r\n?/gu, '\n')
      value = value.replace(/```[^\n]*\n([\s\S]*?)```/gu, (_match, code) => ` ${code} `)
      value = value.split('\n')
        .filter((line) => !/^\s*\|?[\s:|-]+\|[\s:|-]*$/u.test(line))
        .map((line) => line
          .replace(/^\s{0,3}#{1,6}\s+/u, '')
          .replace(/^\s*>\s?/u, '')
          .replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+/u, '')
          .replace(/^\s*\|(.*)\|\s*$/u, '$1')
          .replace(/\|/gu, ' · '))
        .join(' ')
      value = value.replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
      value = value.replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
      // A title clipped inside a Markdown link leaves `[label](url...` with no
      // closing parenthesis; keep the label instead of showing raw syntax.
      value = value.replace(/!?\[([^\]]*)\]\([^)]*$/gu, '$1')
      value = value.replace(/(^|\s)#{1,6}\s+/gu, '$1')
      value = value.replace(/```[A-Za-z0-9_+.#-]*\s*/gu, ' ')
      // CommonMark does not treat intraword underscores as emphasis; escaping
      // them keeps paths such as sample_20261124 readable in compact rows.
      value = value.replace(/(?<=\w)_(?=\w)/gu, '\\_')
      value = value.replace(/^(?:\s*@[^\s，,]+[\s，,]*)+/u, '')
      return value.replace(/\s+/gu, ' ').trim()
    }

    /** Plain one-line text for search snippets and other non-Markdown rows. */
    function plainPreviewText(text) {
      return compactMarkdownText(text)
        .replace(/\\_/gu, '_')
        .replace(/\*\*|__|~~|`/gu, '')
        .replace(/\s+/gu, ' ')
        .trim()
    }

    /** Use the first sentence as the compact card title so it does not repeat the preview. */
    function compactThreadTitle(text) {
      const compact = compactMarkdownText(text)
      const sentence = compact.split(/(?<=[。！？.!?])\s+/u)[0] ?? compact
      return sentence.length > 96 ? `${sentence.slice(0, 95)}…` : sentence
    }

    function mdCodeFenceFor(text, minimum = 3) {
      let ticks = minimum
      const matches = String(text ?? '').match(/`+/gu)
      if (matches !== null) {
        for (const run of matches) {
          if (run.length >= ticks) ticks = run.length + 1
        }
      }
      return '`'.repeat(ticks)
    }

    function mdInlineCode(text) {
      const value = String(text ?? '')
      if (value === '') return ''
      const fence = mdCodeFenceFor(value, 1)
      const pad = value.startsWith('`') || value.endsWith('`') ? ' ' : ''
      return `${fence}${pad}${value}${pad}${fence}`
    }

    function serializeInlineMarkdown(node) {
      if (node === null || node === undefined) return ''
      if (node.nodeType === 3) return node.nodeValue ?? ''
      if (node.nodeType !== 1) return ''
      const tag = node.tagName
      if (tag === 'BR') return '\n'
      if (tag === 'IMG' || tag === 'BUTTON' || tag === 'SVG' || tag === 'INPUT') return ''
      if (tag === 'CODE') {
        if (node.parentElement?.tagName === 'PRE') return node.textContent ?? ''
        return mdInlineCode(node.textContent ?? '')
      }
      const inner = [...node.childNodes].map((child) => serializeInlineMarkdown(child)).join('')
      if (tag === 'STRONG' || tag === 'B') return inner.trim() === '' ? inner : `**${inner}**`
      if (tag === 'EM' || tag === 'I') return inner.trim() === '' ? inner : `*${inner}*`
      if (tag === 'DEL' || tag === 'S') return inner.trim() === '' ? inner : `~~${inner}~~`
      if (tag === 'A') {
        const href = node.getAttribute('href') ?? ''
        if (href === '' || href === inner.trim()) return inner || href
        return `[${inner}](${href})`
      }
      return inner
    }

    function serializeListMarkdown(listNode, depth = 0) {
      const ordered = listNode.tagName === 'OL'
      let counter = Number.parseInt(listNode.getAttribute('start') ?? '1', 10)
      if (!Number.isFinite(counter)) counter = 1
      const lines = []
      const indent = '  '.repeat(depth)
      for (const child of listNode.children) {
        if (child.tagName !== 'LI') continue
        const explicitValue = child.getAttribute('value')
        if (ordered && explicitValue !== null && /^\d+$/u.test(explicitValue)) counter = Number.parseInt(explicitValue, 10)
        let prefix = child.dataset?.copyPrefix ?? ''
        if (prefix === '') {
          const checkbox = child.querySelector(':scope > input[type=checkbox]')
          const box = checkbox ? (checkbox.checked ? '[x] ' : '[ ] ') : ''
          prefix = `${indent}${ordered ? `${counter}. ` : '- '}${box}`
        }
        const inlineParts = []
        const nestedLists = []
        for (const sub of child.childNodes) {
          if (sub.nodeType === 1 && (sub.tagName === 'UL' || sub.tagName === 'OL')) {
            nestedLists.push(sub)
          } else if (sub.nodeType === 1 && sub.tagName === 'INPUT') {
            continue
          } else {
            inlineParts.push(serializeInlineMarkdown(sub))
          }
        }
        const label = inlineParts.join('').replace(/\s*\n\s*/gu, ' ').trim()
        if (label !== '') lines.push(`${prefix}${label}`)
        for (const nested of nestedLists) {
          const nestedText = serializeListMarkdown(nested, depth + 1)
          if (nestedText !== '') lines.push(nestedText)
        }
        counter += 1
      }
      return lines.join('\n')
    }

    function serializeTableMarkdown(tableNode) {
      const rows = [...tableNode.querySelectorAll('tr')]
      const width = rows.reduce((max, row) => Math.max(max, row.cells.length), 0)
      if (!width) return ''
      const lines = []
      for (const [index, row] of rows.entries()) {
        // A drag starting halfway through the header omits its first cells.
        // Pad the clipped row instead of truncating the wider rows below it.
        const left = index === 0 ? width - row.cells.length : 0
        const format = (values, fill) => {
          const cells = Array(width).fill(fill)
          values.forEach((value, column) => { cells[left + column] = value })
          return `| ${cells.join(' | ')} |`
        }
        const cells = [...row.cells]
        lines.push(format(cells.map((cell) => serializeInlineMarkdown(cell).replace(/\s*\n\s*/gu, ' ').replace(/\|/gu, '\\|').trim()), ''))
        if (index === 0 && (row.parentElement?.tagName === 'THEAD' || row.querySelector('th'))) {
          const alignments = cells.map((cell) => {
            if (cell.style.textAlign === 'center') return ':---:'
            if (cell.style.textAlign === 'right') return '---:'
            return '---'
          })
          lines.push(format(alignments, '---'))
        }
      }
      return lines.join('\n')
    }

    function serializeBlockMarkdown(node) {
      if (node === null || node === undefined) return ''
      if (node.nodeType === 3) return node.nodeValue ?? ''
      if (node.nodeType !== 1) return ''
      const tag = node.tagName
      if (tag === 'IMG' || tag === 'BUTTON' || tag === 'SVG') return ''
      if (tag === 'HR') return '---'
      if (/^H[1-6]$/u.test(tag)) {
        const level = Number(tag[1])
        const content = serializeInlineMarkdown(node).trim()
        return content === '' ? '' : `${'#'.repeat(level)} ${content}`
      }
      if (node.classList?.contains('mc-team-md-code')) {
        const pre = node.querySelector('pre')
        const codeText = (pre?.textContent ?? node.textContent ?? '').replace(/\r\n?/gu, '\n')
        const langSpan = [...node.children].find((child) => child.tagName === 'SPAN')
        const lang = langSpan ? (langSpan.textContent ?? '').trim() : ''
        const fence = mdCodeFenceFor(codeText)
        return `${fence}${lang}\n${codeText}\n${fence}`
      }
      if (tag === 'PRE') {
        const codeText = (node.textContent ?? '').replace(/\r\n?/gu, '\n').replace(/\n$/u, '')
        const fence = mdCodeFenceFor(codeText)
        return `${fence}\n${codeText}\n${fence}`
      }
      if (tag === 'BLOCKQUOTE') {
        const body = serializeBlocksMarkdown(node)
        if (body === '') return ''
        return body.split('\n').map((line) => (line === '' ? '>' : `> ${line}`)).join('\n')
      }
      if (node.classList?.contains('mc-team-md-table')) {
        const table = node.querySelector('table')
        return table ? serializeTableMarkdown(table) : serializeBlocksMarkdown(node)
      }
      if (tag === 'TABLE') return serializeTableMarkdown(node)
      if (tag === 'UL' || tag === 'OL') return serializeListMarkdown(node, 0)
      if (tag === 'P') return serializeInlineMarkdown(node).trim()
      if (tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE') return serializeBlocksMarkdown(node)
      return serializeInlineMarkdown(node)
    }

    function serializeBlocksMarkdown(container) {
      const blocks = []
      let inlineBuffer = ''
      const flushInline = () => {
        const trimmed = inlineBuffer.trim()
        if (trimmed !== '') blocks.push(trimmed)
        inlineBuffer = ''
      }
      const isBlockElement = (el) => {
        if (el.nodeType !== 1) return false
        const tag = el.tagName
        return /^H[1-6]$/u.test(tag) || tag === 'P' || tag === 'PRE' || tag === 'BLOCKQUOTE' || tag === 'UL' || tag === 'OL' || tag === 'TABLE' || tag === 'HR' || tag === 'DIV' || el.classList?.contains('mc-team-md-code') || el.classList?.contains('mc-team-md-table')
      }
      for (const child of container.childNodes) {
        if (isBlockElement(child)) {
          flushInline()
          const rendered = serializeBlockMarkdown(child).trim()
          if (rendered !== '') blocks.push(rendered)
        } else {
          inlineBuffer += serializeInlineMarkdown(child)
        }
      }
      flushInline()
      return blocks.join('\n\n')
    }

    const MD_RICH_SELECTOR = 'h1, h2, h3, h4, h5, h6, pre, code, strong, em, del, a[href], blockquote, hr, table, ul, ol, li, .mc-team-md-code, .mc-team-md-table'

    // Rebuild a selected chat fragment into Markdown (preserving headings,
    // lists, task checkboxes, tables, blockquotes, links, emphasis and fenced
    // code blocks) while keeping raw plain text when selecting inside a single
    // code span/block or plain prose so copying commands/paths stays verbatim.
    function selectedMessageText(selection, clipboard) {
      const range = selection.getRangeAt(0)
      const ancestor = range.commonAncestorContainer
      const container = ancestor.nodeType === 1 ? ancestor : ancestor.parentElement
      const plain = () => normalizeCopiedText(selection.toString())
      if (!container) return plain()
      const messageBody = container.closest('.mc-team-msg-text, .mc-team-automation-text')
      // Selections strictly inside a single inline <code> or <pre> stay verbatim
      // so copying a shell command, file path, or identifier never adds fences.
      if (container.closest('code, pre') !== null) return selection.toString()
      const list = container.closest('.mc-team-md-list')
      const heading = container.closest('h1, h2, h3, h4, h5, h6')
      const quote = container.closest('blockquote')
      const table = container.closest('td, th') ? null : container.closest('table')
      // cloneContents omits the common ancestor. Restore a fully selected
      // label, but never attach a destination to a partial link selection.
      const inline = container.closest('strong, em, del, a[href]')
      const wholeInline = inline && inline.textContent === range.toString()
      const hasList = Boolean(list || container.querySelector('.mc-team-md-list'))
      const hasRich = Boolean(messageBody && (hasList || heading || quote || table || wholeInline || container.querySelector(MD_RICH_SELECTOR)))
      if (!hasList && !hasRich) return plain()

      const copy = document.createElement('div')
      const fragment = range.cloneContents()
      if (wholeInline) {
        const wrapper = inline.cloneNode(false)
        wrapper.append(fragment)
        fragment.append(wrapper)
      }
      if (list) {
        // cloneContents excludes the common ancestor, even if it is the entire list.
        const wrapper = list.cloneNode(false)
        if (list === container) wrapper.append(fragment)
        else {
          const item = container.closest('li')
          if (item && !fragment.querySelector('li')) {
            const label = document.createRange()
            label.selectNodeContents(item)
            const nested = item.querySelector('.mc-team-md-list')
            if (nested) label.setEndBefore(nested)
            if (label.toString() !== fragment.textContent) {
              // Partial selection inside a single list item: still serialize
              // inline formatting (links, bold, inline code) when present.
              if (fragment.querySelector(MD_RICH_SELECTOR)) {
                copy.append(fragment)
                copy.querySelectorAll('img, button, svg, .mc-team-msg-actions, .mc-team-msg-meta, .mc-team-msg-time').forEach((node) => node.remove())
                if (messageBody && clipboard) clipboard.setData('text/html', copy.innerHTML)
                return serializeBlocksMarkdown(copy)
              }
              return plain()
            }
          }
          const selected = item ? item.cloneNode(false) : document.createElement('li')
          selected.append(fragment)
          wrapper.append(selected)
        }
        copy.append(wrapper)
      } else if (heading) {
        const wrapper = heading.cloneNode(false)
        wrapper.append(fragment)
        copy.append(wrapper)
      } else if (table && !fragment.querySelector('table')) {
        const wrapper = table.cloneNode(false)
        if (fragment.querySelector('tr')) wrapper.append(fragment)
        else {
          const row = container.closest('tr')
          if (row) {
            const tr = row.cloneNode(false)
            tr.append(fragment)
            wrapper.append(tr)
          } else {
            copy.append(fragment)
          }
        }
        if (wrapper.childNodes.length > 0) copy.append(wrapper)
      } else if (quote && !fragment.querySelector('blockquote')) {
        const wrapper = quote.cloneNode(false)
        wrapper.append(fragment)
        copy.append(wrapper)
      } else {
        copy.append(fragment)
      }
      copy.querySelectorAll('img, button, svg, .mc-team-msg-actions, .mc-team-msg-meta, .mc-team-msg-time').forEach((node) => node.remove())
      const items = copy.querySelectorAll('li[data-copy-prefix]')
      for (const item of items) {
        // A selection starting in a sublist can also contain its empty parent.
        const hasLabel = [...item.childNodes].some((node) => node.tagName !== 'OL' && node.tagName !== 'UL' && node.textContent.trim())
        if (!hasLabel) {
          item.parentElement.before(...item.children)
          item.remove()
        }
      }
      if (messageBody) {
        for (const ol of copy.querySelectorAll('ol')) {
          if (ol.firstElementChild?.hasAttribute('value')) ol.start = ol.firstElementChild.value
        }
        // A drag beginning on the task label omits its preceding checkbox.
        const start = range.startContainer
        const checkbox = start.parentElement?.closest('li')?.querySelector(':scope > input[type=checkbox]')
        const first = copy.querySelector('li')
        if (checkbox && first && !first.querySelector(':scope > input')) first.prepend(checkbox.cloneNode(false))
        if (clipboard) clipboard.setData('text/html', copy.innerHTML)
      }
      if (copy.querySelector(MD_RICH_SELECTOR)) {
        const markdown = serializeBlocksMarkdown(copy)
        if (markdown.trim() !== '') return markdown
      }
      return plain()
    }

    /** Normalize copied selection text: trim edges and collapse blank runs. */
    function normalizeCopiedText(value) {
      const lines = String(value ?? '')
        .replace(/\r\n?/gu, '\n')
        .replace(/\u00a0/gu, ' ')
        .split('\n')
        .map((line) => line.replace(/[ \t]+$/u, ''))
      while (lines.length > 0 && lines[0].trim() === '') lines.shift()
      while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
      const output = []
      let blank = false
      for (const line of lines) {
        if (line.trim() === '') {
          if (!blank) output.push('')
          blank = true
        } else {
          output.push(line)
          blank = false
        }
      }
      return output.join('\n')
    }

    /** Write text to the clipboard, with a selection fallback for plain HTTP. */
    async function writeTextToClipboard(text) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch { /* use the fallback below */ }
      try {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        const onCopy = (event) => {
          if (event.clipboardData !== undefined && event.clipboardData !== null) {
            event.clipboardData.setData('text/plain', text)
            event.preventDefault()
          }
        }
        document.addEventListener('copy', onCopy, true)
        try {
          area.select()
          return document.execCommand('copy')
        } finally {
          document.removeEventListener('copy', onCopy, true)
          area.remove()
        }
      } catch { return false }
    }

    /** Render Markdown text into a React node array. */
    // Parsed message bodies are pure functions of their text and React elements
    // are immutable, so identical text reuses the previous tree; this keeps a
    // snapshot re-render from re-parsing every visible message.
    const markdownCache = new Map()
    const MARKDOWN_CACHE_LIMIT = 800

    function renderMarkdown(text, highlight) {
      const source = String(text ?? '')
      const mark = String(highlight ?? '')
      const cacheKey = mark === '' ? source : `${source}\u0000${mark}`
      const cached = markdownCache.get(cacheKey)
      if (cached !== undefined) return cached
      const rendered = renderMarkdownUncached(source, mark)
      if (markdownCache.size >= MARKDOWN_CACHE_LIMIT) markdownCache.delete(markdownCache.keys().next().value)
      markdownCache.set(cacheKey, rendered)
      return rendered
    }

    function renderMarkdownUncached(text, highlight) {
      const lines = String(text ?? '').replace(/\r\n?/gu, '\n').split('\n')
      const blocks = []
      let index = 0
      while (index < lines.length) {
        const line = lines[index]
        if (/^\s*$/u.test(line)) {
          index += 1
          continue
        }
        const fence = /^\s*(```+|~~~+)\s*([A-Za-z0-9_+.#-]*)\s*$/u.exec(line)
        if (fence !== null) {
          const closing = new RegExp(`^\\s*${fence[1][0]}{3,}\\s*$`, 'u')
          const code = []
          index += 1
          while (index < lines.length && !closing.test(lines[index])) {
            code.push(lines[index])
            index += 1
          }
          if (index < lines.length) index += 1
          blocks.push(h(
            'div',
            { key: `code-${index}`, style: styles.mdPreWrap, className: 'mc-team-md-code' },
            fence[2] === '' ? null : h('span', { style: styles.mdPreLang }, fence[2]),
            h('pre', { style: styles.mdPre }, h('code', { style: styles.mdPreCode }, ...mdMarked(code.join('\n'), highlight, `code-${index}`))),
          ))
          continue
        }
        const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/u.exec(line)
        if (heading !== null) {
          const level = heading[1].length
          blocks.push(h(
            `h${level}`,
            { key: `heading-${index}`, style: Object.assign({}, styles.mdHeading, MD_HEADING_STYLES[level]), className: 'mc-team-md-heading' },
            ...mdInline(heading[2], `heading-${index}`, highlight),
          ))
          index += 1
          continue
        }
        if (/^\s*(?:---+|\*\*\*+|___+)\s*$/u.test(line)) {
          blocks.push(h('hr', { key: `hr-${index}`, style: styles.mdHr }))
          index += 1
          continue
        }
        if (/^\s*>/u.test(line)) {
          const quote = []
          while (index < lines.length && /^\s*>/u.test(lines[index])) {
            quote.push(lines[index].replace(/^\s*>\s?/u, ''))
            index += 1
          }
          blocks.push(h('blockquote', { key: `quote-${index}`, style: styles.mdQuote, className: 'mc-team-md-quote' }, ...renderMarkdown(quote.join('\n'), highlight)))
          continue
        }
        const table = mdTableAt(lines, index, highlight)
        if (table !== undefined) {
          blocks.push(table.node)
          index = table.next
          continue
        }
        const list = mdListAt(lines, index, highlight)
        if (list !== undefined) {
          blocks.push(list.node)
          index = list.next
          continue
        }
        const paragraph = []
        while (index < lines.length && lines[index].trim() !== '' && !mdIsBlockStart(lines[index])) {
          paragraph.push(lines[index])
          index += 1
        }
        if (paragraph.length === 0) {
          // A block-looking line that no parser claimed (for example a lone
          // table separator) remains readable text rather than disappearing.
          paragraph.push(lines[index])
          index += 1
        }
        const children = []
        paragraph.forEach((paragraphLine, lineIndex) => {
          if (lineIndex > 0) children.push(h('br', { key: `br-${index}-${lineIndex}` }))
          children.push(...mdInline(paragraphLine, `p-${index}-${lineIndex}`, highlight))
        })
        blocks.push(h('p', { key: `p-${index}`, style: styles.mdParagraph, className: 'mc-team-md-paragraph' }, ...children))
      }
      return blocks
    }
