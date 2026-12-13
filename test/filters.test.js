// C6, C7: the semantic layer must refuse what it cannot compress safely.
import { pickFilter, isUsefulSemantic, isUnsafeFailure, SEMANTIC_FILTERS, splitTail, filterBody } from '../index.js'
import assert from 'node:assert/strict'

const cargo = '   Compiling a v0.1.0\ntest tests::a ... ok\ntest result: ok. 300 passed; 0 failed'
const unrelated = Array.from({ length: 50 }, (_, i) => `plain log line ${i}`).join('\n')

assert.equal(pickFilter('cargo test', cargo), 'cargo-test')
assert.equal(pickFilter('cd x && cargo test -p foo', cargo), 'cargo-test')
assert.equal(pickFilter('cargo test', cargo + '\n\nfailures:\n---- a ----\nthread panicked', true), 'cargo-test')
assert.equal(pickFilter('cargo test', unrelated), null)
assert.equal(pickFilter('git diff', 'diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b'), 'git-diff')
assert.equal(pickFilter('git diff', unrelated), null)
assert.equal(pickFilter('git log', 'commit 0123456789abcdef\nAuthor: a\n\n    m'), null) // C6: multi-paragraph bodies lose hash/author/date under rtk
assert.equal(pickFilter('git -C D:/x log', 'commit 0123456789abcdef'), null)
assert.equal(pickFilter('git --no-pager log', 'commit 0123456789abcdef'), null)
assert.equal(pickFilter('git -c core.pager=cat diff', 'diff --git a/x b/x'), 'git-diff')
assert.equal(pickFilter('git -C D:/x diff', 'diff --git a/x b/x'), 'git-diff')
assert.equal(pickFilter('git -C D:/x status', 'commit 0123456789abcdef'), null)
assert.equal(pickFilter('pytest -q', 'collected 12 items\n\n===2019'), 'pytest')
assert.equal(pickFilter('pytest', 'collected 12 items\n___ test_bad ___', true), 'pytest')
assert.equal(pickFilter('git -C D:/x diff', 'diff --git a/x b/x', true), 'git-diff')
assert.equal(pickFilter('vitest', ' ✓ src/a.test.ts (5 tests)\n Tests  1 failed', true), null)
assert.equal(pickFilter('vitest run', ' ✓ src/a.test.ts (5 tests) 4ms\n Tests  20 passed'), 'vitest')
assert.equal(pickFilter('pytest', 'x'.repeat(1000)), null)
assert.equal(pickFilter('', cargo), null)
assert.ok(!SEMANTIC_FILTERS.grep && !SEMANTIC_FILTERS['git-status'] && !SEMANTIC_FILTERS['go-test'])
assert.ok(isUsefulSemantic('a'.repeat(1000), 'b'.repeat(100)))
assert.ok(!isUsefulSemantic('a'.repeat(1000), 'a'.repeat(1000)))
assert.ok(!isUsefulSemantic('abc', ''))
assert.ok(isUnsafeFailure('error[E0425]: cannot find value', true))
assert.ok(!isUnsafeFailure('test result: FAILED. 1 passed; 1 failed', true))
assert.ok(!isUnsafeFailure('test result: FAILED. 2 passed; 1 failed\n\nerror: test failed, to rerun pass `--lib`', true))
assert.ok(!isUnsafeFailure('error[E0425]: x', false))
assert.equal(splitTail('out\n[stderr]\nerr\n[exit code: 1]').tail, '[stderr]\nerr\n[exit code: 1]')
assert.equal(filterBody(Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n')).elidedLines, 300)
assert.equal(filterBody('a\n'.repeat(500)).text.trimEnd(), 'a  (x500)')
console.log('dsh-rtk tests: ok')
