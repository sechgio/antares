'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FIXTURES = path.resolve(__dirname, '../../tests/fixtures/agent-eval');
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const record = (value) => value != null && Object.getPrototypeOf(value) === Object.prototype;
const list = (value) => Array.isArray(value) && value.length > 0;
const callable = (value) => typeof value === 'function';
const pattern = (value) => value instanceof RegExp && !value.global && !value.sticky && !value.test('');
const unique = (items) => new Set(items).size === items.length;
const strings = (items) => list(items) && items.every(text) && unique(items);
const filename = (name) => text(name) && !/[\\/:*?"<>|]|[. ]$/.test(name);

function seedFiles(files) {
  if (!Array.isArray(files)) return false;
  for (const file of files) {
    if (!record(file) || !filename(file.name) || Object.keys(file).length !== 2) return false;
    if (typeof file.content === 'string') continue;
    if (!filename(file.source)) return false;
    const stat = fs.lstatSync(path.join(FIXTURES, file.source), { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size) return false;
  }
  return unique(files.map((file) => file.name.toLowerCase()));
}

function validMock(turns) {
  return (
    callable(turns) ||
    (list(turns) &&
      turns.every(
        (turn) => text(turn) || (Array.isArray(turn) && turn.length === 2 && text(turn[0]) && record(turn[1])),
      ))
  );
}

const common = {
  id: (id) => text(id) && /^[a-z0-9_]+$/.test(id),
  prompt: text,
  title: text,
  seedFiles,
  expect: (names, assertions) => strings(names) && names.every((name) => Object.hasOwn(assertions, name)),
};
const legacy = {
  ...common,
  steps: (steps) =>
    list(steps) &&
    steps.every(
      (step) =>
        record(step) &&
        text(step.prompt) &&
        Object.keys(step).every(
          (key) => key === 'prompt' || (key === 'newSession' && typeof step.newSession === 'boolean'),
        ),
    ),
};
const scenario = {
  ...common,
  steps: legacy.steps,
  mock: validMock,
  attachFiles: (value) => typeof value === 'boolean',
  mockMaxRounds: (value) => Number.isSafeInteger(value) && value > 0,
  tools: callable,
  verify: callable,
  answer: (value) =>
    record(value) &&
    Object.keys(value).every((key) => ['id', 'patterns', 'exclude'].includes(key)) &&
    (!Object.hasOwn(value, 'exclude') || pattern(value.exclude)) &&
    ['answer_content', 'answer_values'].includes(value.id) &&
    list(value.patterns) &&
    value.patterns.every(pattern) &&
    unique(value.patterns.map(String)),
  questionMatches: pattern,
  requiredTools: strings,
  resultContains: strings,
  approvals: (value) => Number.isSafeInteger(value) && value >= 0,
  routine: (value) => ['noop', 'done'].includes(value),
};

function hasGrader(task) {
  return [task.answer, task.questionMatches, task.verify].filter(Boolean).length === 1;
}

function validateCatalog(scenarios, legacyTasks, assertions) {
  const ids = new Set();
  for (const [tasks, fields] of [
    [scenarios, scenario],
    [legacyTasks, legacy],
  ]) {
    for (const task of tasks) {
      const fail = (field) => {
        throw new Error('agent-eval ' + (task?.id || '(sin id)') + ' · campo inválido ' + field);
      };
      if (!record(task)) fail('task');
      for (const key of ['id', 'prompt', 'seedFiles']) {
        if (!Object.hasOwn(task, key)) fail(key);
      }
      for (const key of Object.keys(task)) {
        if (!Object.hasOwn(fields, key) || !fields[key](task[key], assertions)) fail(key);
      }
      if (ids.has(task.id)) fail('id duplicado');
      ids.add(task.id);
      if (fields === legacy) continue;
      if (!task.mock) fail('mock');
      if (!hasGrader(task)) fail('answer / questionMatches / verify');
      if (task.attachFiles && !task.seedFiles.length) fail('attachFiles');
      if (task.resultContains && !task.requiredTools) fail('resultContains');
      if (task.routine && !task.requiredTools?.includes('task_report')) fail('routine');
      if (Array.isArray(task.mock)) {
        const tools = new Set(task.mock.filter(Array.isArray).map(([name]) => name));
        if (task.requiredTools?.some((name) => !tools.has(name))) fail('requiredTools');
        if (task.expect?.includes('no_tools') && tools.size) fail('expect');
        if (task.questionMatches && !tools.has('ask_user')) fail('questionMatches');
        if (task.approvals && !tools.has('shell_run')) fail('approvals');
      }
    }
  }
}

module.exports = { FIXTURES, hasGrader, validateCatalog };
