// Group by the original path. Only shorten its display label.
export function projectLabels(paths: Iterable<string>) {
  const parts = new Map<string, string[]>();
  const counts = new Map<string, number>();
  for (const path of new Set(paths)) {
    const names = path.split(/[\\/]/).filter(Boolean);
    const suffixes = names.map((_, i) => names.slice(-1 - i).join('/'));
    for (const suffix of suffixes) counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
    parts.set(path, suffixes);
  }
  const labels = new Map<string, string>();
  for (const [path, suffixes] of parts) {
    labels.set(path, suffixes.find(s => counts.get(s) === 1) ?? (path || '无项目目录'));
  }
  return labels;
}
