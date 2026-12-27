// The button and its request use the same jobs, in the order shown.
export function scoreBatchFor(items, picked, maxPerRun, t) {
  const unscored = items.filter(item => !item.score).map(item => item.id);
  const ids = picked.size ? unscored.filter(id => picked.has(id)) : unscored.slice(0, maxPerRun || unscored.length);
  const count = ids.length;
  const left = unscored.length - count;
  return {
    ids,
    label: t(`给 ${count} 个岗位打分`, `Score ${count} ${count === 1 ? 'job' : 'jobs'}`),
    title: t(`本次打分后，列表中还剩 ${left} 个岗位未打分。`, `${left} ${left === 1 ? 'job' : 'jobs'} in this list will remain unscored.`),
  };
}
