// What a guard would have done when USDC broke in March 2023: the contract's own rule, run over real
// prices minute by minute. The contract itself is run over the same file, and must agree, in
// contracts/tripwire/tests/march.rs; `npm test` checks this copy against the same answers.

/** The rule the demo's markets use: a feed counts for ten minutes, within 2% of the median, two of three. */
export const RULE = { maxAge: 600, maxDevBps: 200, quorum: 2 };

export type March = {
  /** Unix time of the first minute, and how many minutes there are. */
  from: number;
  n: number;
  names: string[];
  /** Per feed and minute: the last price traded, or null when that trade is too old to count. In dollars. */
  feeds: (number | null)[][];
  /** The price a guard sees at the end of each minute, or null when too few feeds agree. */
  price: (number | null)[];
};

/** The time at the end of minute `i`, when its last trade is known. */
export const timeOf = (m: { from: number }, i: number) => m.from + (i + 1) * 60;

const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};

/** The contract's `health`: the median, without anything too far from it. Whole numbers in, so no rounding. */
function decide(fresh: number[]): number | null {
  if (!fresh.length) return null;
  const m0 = median(fresh);
  const kept = fresh.filter((p) => Math.abs(p - m0) * 10_000 <= m0 * RULE.maxDevBps);
  return kept.length >= RULE.quorum ? median(kept) : null;
}

export function parse(text: string): March {
  const lines = text.trim().split('\n').filter((l) => !l.startsWith('#'));
  const head = lines[0].split(' '); // from <time> step 60 feeds <name> <name> <name>
  const names = head.slice(5);
  const rows = lines.slice(1);
  const feeds: (number | null)[][] = names.map(() => []);
  const price: (number | null)[] = [];
  const last = names.map(() => ({ p: 0, i: -Infinity }));
  rows.forEach((row, i) => {
    const fresh: number[] = [];
    row.split(' ').forEach((v, f) => {
      if (v !== '.') last[f] = { p: Number(v), i };
      const ok = (i - last[f].i) * 60 <= RULE.maxAge;
      feeds[f].push(ok ? last[f].p / 1e5 : null);
      if (ok) fresh.push(last[f].p);
    });
    const p = decide(fresh);
    price.push(p === null ? null : p / 1e5);
  });
  return { from: Number(head[1]), n: rows.length, names, feeds, price };
}

export type Run = {
  /** The minute the guard armed for the last time, and the minute it fired. */
  armed: number | null;
  fired: number | null;
  /** The price it fired at. */
  at: number | null;
  /** How often it armed and stood down again before that. */
  stoodDown: number;
};

/** The contract's `poke`, called at the end of every minute until the guard fires. */
export function run(m: March, line: number, wait: number): Run {
  let armed: number | null = null;
  let stoodDown = 0;
  for (let i = 0; i < m.n; i++) {
    const p = m.price[i];
    if (p === null) continue; // unsure: nothing changes
    if (p >= line) {
      if (armed !== null) stoodDown++;
      armed = null;
    } else {
      armed ??= i;
      if ((i - armed) * 60 >= wait) return { armed, fired: i, at: p, stoodDown };
    }
  }
  return { armed, fired: null, at: null, stoodDown };
}
