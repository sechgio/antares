const assert = require('node:assert/strict');
const { startPythonProbe } = require('./helpers/python-probe');

const script = [
  'import json, sys',
  'for line in sys.stdin:',
  '    request = json.loads(line)',
  '    if request.get("exit"):',
  '        sys.exit(7)',
  '    print(json.dumps({"id": request["id"], "result": request["value"]}))',
].join('\n');

async function run() {
  const python = startPythonProbe('Probe de prueba', script);
  try {
    assert.deepEqual(await python.request({ value: 'respuesta' }), 'respuesta');
    await assert.rejects(python.request({ exit: true }), /terminó \(7\)/);
    await assert.rejects(python.request({ value: 'tarde' }), /terminó \(7\)/);
  } finally {
    await python.close();
  }
  await python.close();
  console.log('Python probe closes after an early exit');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
