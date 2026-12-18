// Render data only. Never execute chart markup or remote scripts.
export function renderCharts(text: string, width: number) {
  return text.replace(/^`{3}chart[ \t]*\r?\n([\s\S]*?)^`{3}[ \t]*\r?$/gim, (raw, body) => {
    if (body.length > 100000) return raw
    try {
      const spec = JSON.parse(body)
      const data = spec.data ?? spec
      const labels = data.labels ?? spec.labels ?? spec.xAxis?.data
      const groups = data.datasets ??
        spec.series ?? [{ data: data.values instanceof Array ? data.values : data }]
      if (!Array.isArray(groups) || groups.length > 12) return raw
      const title = spec.title?.text ?? spec.title ?? spec.options?.plugins?.title?.text
      const result: string[] = typeof title === 'string' ? [title] : []
      for (const group of groups) {
        const values = group.data ?? group.values
        if (!Array.isArray(values) || !values.length || values.length > 200) return raw
        const points = values.map((v: any, i: number) => {
          const name = v?.label ?? v?.name ?? v?.x ?? labels?.[i] ?? i + 1
          const number = v?.value ?? v?.y ?? v
          if (!Number.isFinite(number)) throw Error('Unknown value')
          return { name: String(name), number }
        })
        const max = Math.max(...points.map((p) => Math.abs(p.number))) || 1
        const size = Math.min(24, Math.floor(width / 3), Math.max(...points.map((p) => p.name.length)))
        const bars = Math.max(4, Math.min(48, width - size - 13))
        if (group.label || group.name) result.push(String(group.label || group.name))
        for (const { name, number } of points) {
          const count = number === 0 ? 0 : Math.max(1, Math.round((Math.abs(number) * bars) / max))
          const label = name.length > size ? name.slice(0, size - 1) + '…' : name.padEnd(size)
          result.push(label + ' ' + (number < 0 ? '−' : '│') + '█'.repeat(count) + ' ' + number)
        }
      }
      return result.length ? result.join('\n') : raw
    } catch {
      return raw
    }
  })
}
