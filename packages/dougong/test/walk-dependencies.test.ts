import { expect, it } from 'vitest';
import { walkDependencies } from '../src/advanced';

it('enters each node once and leaves it after everything it depends on', () => {
  const graph = new Map<string, Iterable<string>>([
    ['app', new Set(['left', 'right'])],
    ['left', ['base']],
    ['right', ['base', 'left']],
    ['base', []],
  ]);
  const trace: string[] = [];
  walkDependencies(['app', 'base'], (node) => graph.get(node)!, {
    enter: (node, parent) => void trace.push(`${parent ?? 'root'} -> ${node}`),
    leave: (node) => void trace.push(`${node} done`),
  });
  expect(trace).toEqual([
    'root -> app',
    'app -> left',
    'left -> base',
    'base done',
    'left done',
    'app -> right',
    'right done',
    'app done',
  ]);
});

it('reports only the cycle on the current path and continues', () => {
  const graph = new Map([
    ['entry', ['one']],
    ['one', ['two']],
    ['two', ['one', 'self']],
    ['self', ['self']],
  ]);
  const cycles: string[] = [];
  walkDependencies(['entry'], (node) => graph.get(node)!, {
    cycle: (path) => void cycles.push(path.join(' -> ')),
  });
  expect(cycles).toEqual(['one -> two -> one', 'self -> self']);
});

it.each(['enter', 'leave', 'cycle'] as const)('rejects an asynchronous %s visitor', (event) => {
  const asynchronous = () => Promise.resolve();
  expect(() => walkDependencies([0], () => [0], { [event]: asynchronous })).toThrow(
    'Dependency visitors must be synchronous',
  );
});
