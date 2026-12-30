import { open } from 'node:fs/promises'

const WINDOW = 64 * 1024

// The watchdog exits on a new event. Its JSON alert can be overwritten by the
// next run, so checkpoint complete lines of the append-only log instead.
export async function readWatchEvents(path, cursor, now) {
  const file = await open(path, 'r')
  try {
    const { size, ino, mtimeMs } = await file.stat()
    const resume = cursor?.ino === ino && cursor.offset <= size
    const start = resume ? cursor.offset : Math.max(0, size - WINDOW)
    const buffer = Buffer.alloc(Math.min(size - start, WINDOW))
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start)
    const end = buffer.lastIndexOf(10, bytesRead - 1) + 1
    const lines = buffer.toString('utf8', 0, end).split('\n').filter(Boolean)
    const events = []
    // On first installation, don't reopen historical incidents.
    for (const line of cursor ? lines : lines.slice(-1)) {
      const match = /^\[([\d :\-]+)\] .* events=(.*) fresh=([1-9]\d*)$/.exec(line)
      if (!match) continue
      // Never copy raw log tails, commands, or ssh diagnostics to a prompt.
      const ids = [...match[2].matchAll(/\((\d+)\)/g)].map((item) => item[1])
      events.push({ at: match[1], jobs: [...new Set(ids)].slice(0, 30) })
    }
    const oversized = !end && bytesRead === WINDOW
    return {
      cursor: { ino, offset: start + (oversized ? bytesRead : end) },
      events,
      problem: oversized ? '监控日志行过长，请核实遗漏的事件' : now - mtimeMs > 12 * 60000 ? '作业监控已超过 12 分钟没有更新，请核实监控和作业状态' : '',
    }
  } finally {
    await file.close()
  }
}
