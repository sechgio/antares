// @external(GitHub Actions) Medianas en segundos de los procesos más largos en Windows, CI #1769, #1770 y #1772.
const seconds = new Map([
  ['test-agent-runtime.js', 29],
  ['test-agent-recovery.js', 18],
  ['test-agent-tasks.js', 16],
  ['test-agent-events.js', 14],
  ['test-agent-compaction.js', 13],
  ['test-agent-field-reports.js', 10],
  ['test-agent-eval-trace.js', 9],
  ['test-agent-scheduler.js', 8],
  ['test-agent-artifact-verification.js', 8],
  ['test-agent-rooms.js', 7],
  ['test-agent-tasks-resilience.js', 7],
  ['test-agent-autonomy-doc.js', 7],
  ['test-electron-dialogs.js', 6],
  ['test-agent-attention.js', 5],
]);

const weight = (file) => seconds.get(file) ?? 1;

function selectShard(files, shard) {
  if (!shard) return files;
  const [index, count] = shard.split('/').map(Number);
  if (!Number.isInteger(index) || !Number.isInteger(count) || index < 1 || index > count || count > files.length) {
    throw new Error(`Invalid shard: ${shard}`);
  }
  const ordered = [...files].sort().sort((a, b) => weight(b) - weight(a));
  const groups = Array.from({ length: count }, () => []);
  const loads = Array(count).fill(0);
  if (count === 4) {
    const workers = 4;
    const evaluationSeconds = 30;
    const turnsSeconds = 15;
    loads[2] = workers * evaluationSeconds;
    loads[3] = workers * turnsSeconds;
    for (const i of [2, 3]) {
      const file = ordered.pop();
      groups[i].push(file);
      loads[i] += weight(file);
    }
  }
  for (const file of ordered) {
    const target = loads.indexOf(Math.min(...loads));
    groups[target].push(file);
    loads[target] += weight(file);
  }
  return groups[index - 1];
}

module.exports = { selectShard };
