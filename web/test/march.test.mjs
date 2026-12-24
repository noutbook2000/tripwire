// The site's copy of the rule against the answers the contract gives (contracts/tripwire/tests/march.rs
// checks the contract against the same file).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse, run, timeOf } from '../src/lib/march.ts';

const read = (f) => readFileSync(new URL(`../src/data/${f}`, import.meta.url), 'utf8');
const m = parse(read('usdc-march-2023.txt'));
const want = read('usdc-march-2023-guards.txt').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(' '));

test('the price at the end of every hour is the one the contract gives', () => {
  const hours = want.filter((w) => w[0] === 'price');
  assert.equal(hours.length, m.n / 60);
  for (const [, t, p] of hours) {
    const i = (Number(t) - m.from) / 60 - 1;
    assert.equal(m.price[i] === null ? 'unsure' : String(Math.round(m.price[i] * 1e6)), p, `at ${t}`);
  }
});

test('a guard fires in the same minute and at the same price as the contract', () => {
  const guards = want.filter((w) => w[0] === 'guard');
  assert.ok(guards.length >= 10);
  for (const [, line, wait, t, p] of guards) {
    const r = run(m, Number(line), Number(wait));
    const got = r.fired === null ? ['never', '-'] : [String(timeOf(m, r.fired)), String(Math.round(r.at * 1e6))];
    assert.deepEqual(got, [t, p], `line ${line}, wait ${wait}`);
  }
});
