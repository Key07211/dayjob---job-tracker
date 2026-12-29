// Today offers the configured line alongside the usual match filters.
// Saved uses the same picker without the low-score option.
export function matchOptions(lowScore, t) {
  const scores = new Set([65, 75, 85]);
  if (lowScore != null) scores.add(lowScore);
  return [
    { value: '', label: t('任意匹配度', 'Any match') },
    ...[...scores].sort((a, b) => a - b).map(score => ({
      value: String(score),
      label: score === lowScore ? `${t('≥ 低分线', '≥ low-score line')} (${score})` : `≥ ${score}`,
    })),
  ];
}

// The button and exit animation use the visible rows. The server applies
// the same cutoff across all pages and reports the full count for Undo.
export function lowScoreBatch(items, below) {
  const ids = items.filter(item => item.status === 'new' && item.score && item.score.score < below).map(item => item.id);
  return { ids, body: { below, receipt: true, visibleIds: items.map(item => item.id) } };
}
