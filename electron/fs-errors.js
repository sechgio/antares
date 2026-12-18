function requireMissingFile(error) {
  if (error.code !== 'ENOENT') throw error;
}

module.exports = { requireMissingFile };
