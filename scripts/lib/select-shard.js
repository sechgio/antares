function selectShard(files, shard) {
  if (!shard) return files;
  const [index, count] = shard.split('/').map(Number);
  if (!Number.isInteger(index) || !Number.isInteger(count) || index < 1 || index > count || count > files.length) {
    throw new Error(`Invalid shard: ${shard}`);
  }
  return files.filter((_, position) => position % count === index - 1);
}

module.exports = { selectShard };
