import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './loadTypeScript.mjs';

const { observeAudioOutput } = loadTypeScript('lib/audioOutputState.ts');

test('a device error survives Chrome suspension until the output starts again', () => {
  const context = Object.assign(new EventTarget(), { state: 'running' });
  const reports = [];
  const stop = observeAudioOutput(context, (...report) => reports.push(report));
  context.dispatchEvent(new Event('error'));
  context.state = 'suspended';
  context.dispatchEvent(new Event('statechange'));
  context.state = 'running';
  context.dispatchEvent(new Event('statechange'));
  stop();
  context.dispatchEvent(new Event('error'));
  context.dispatchEvent(new Event('statechange'));
  assert.deepEqual(reports, [[true, false], [false, true], [false, true], [true, false]]);
});

test('initial autoplay suspension and an interrupted tab do not imply hardware failure', () => {
  const context = Object.assign(new EventTarget(), { state: 'suspended' });
  const reports = [];
  const stop = observeAudioOutput(context, (...report) => reports.push(report));
  for (const state of ['running', 'interrupted', 'running']) {
    context.state = state;
    context.dispatchEvent(new Event('statechange'));
  }
  stop();
  assert.deepEqual(reports, [[false, false], [true, false], [false, false], [true, false]]);
});
