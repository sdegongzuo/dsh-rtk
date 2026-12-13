/** Cordis plugin name used by loader diagnostics. */
export const name = 'dsh-rtk'

/** The tool registry whose `tools/post-execute` waterfall this plugin extends. */
export const inject = ['tools']

import { execFile } from 'node:child_process'

/** Tools whose result text is filtered. */
const DEFAULT_TOOLS = ['bash', 'pwsh']
/** Results shorter than this are returned untouched, so small outputs cost nothing. */
const DEFAULT_MIN_CHARS = 512
/** Bodies longer than this many lines are elided in the middle. */
const DEFAULT_MAX_LINES = 200
const DEFAULT_HEAD_LINES = 100
const DEFAULT_TAIL_LINES = 100
/** Filtered-away bytes needed before the original text is saved for recovery. */
const DEFAULT_SPILL_MIN_BYTES = 1024
/** Kill `rtk pipe` after this long; the result then falls back to the generic filter (C3). */
const DEFAULT_PIPE_TIMEOUT_MS = 200
const CARGO_BUDGET_MS = 10

// C6: keep suite totals, ignored tests and interleaved diagnostics verbatim.
export function filterCargoTests(stdout) {
  return stdout.replace(/(?:^|(?<=\n))test \S+ \.\.\. ok(?:\r?\n|$)/g, '')
}

// C2, C3: a late save cannot authorize a replacement after the deadline.
async function saveWithinBudget(store, input, deadline) {
  if (deadline === undefined) return store.saveText(input)
  const remaining = deadline - performance.now()
  if (remaining <= 0) return
  let timer
  try {
    return await Promise.race([
      new Promise(resolve => { timer = setTimeout(resolve, remaining) }),
      store.saveText(input),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Lines from which the rest of the text is a marker this plugin must not touch. */
const TAIL_START = /^\[(stderr|output truncated; full output:|sandbox:|timed out after|stopped:|killed by signal:|exit code:|still running after|some output was dropped)|^\(Omitted .*Full formatted result stored at:/
/** ANSI escape sequences. */
const ANSI = /\u001B\[[0-9;?]*[ -/]*[@-~]/g
/** A line that is only a progress bar or a percentage readout. */
const PROGRESS_LINE = /^[\s=>#.|-]*\d{1,3}%[\s=>#.|-]*$|^[\s=>#.|-]{10,}$/


/**
 * Split result text into the stdout body and the trailing markers that must
 * survive untouched: the `[stderr]` section, truncation and sandbox notices,
 * and the exit-status line the Web client parses from the end.
 * @param {string} text - one tool result's text.
 * @returns {{head: string, tail: string}} the filterable body and the preserved tail.
 */
export function splitTail(text) {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => TAIL_START.test(line))
  if (start <= 0) return { head: start === 0 ? '' : text, tail: start === 0 ? text : '' }
  return { head: lines.slice(0, start).join('\n'), tail: lines.slice(start).join('\n') }
}

/**
 * Read one optional config field without a schema library.
 * @param {unknown} config - the plugin row's config mapping.
 * @param {string} key - field name.
 * @param {'string'|'number'|'boolean'|'array'} kind - expected type.
 * @param {unknown} fallback - value used when the field is absent or invalid.
 * @returns {unknown} the validated field value or the fallback.
 */
function field(config, key, kind, fallback) {
  if (typeof config !== 'object' || config === null) return fallback
  const value = config[key]
  if (kind === 'array') {
    if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) return fallback
    return value
  }
  if (typeof value !== kind) return fallback
  if (kind === 'number' && (!Number.isFinite(value) || value <= 0)) return fallback
  return value
}

/**
 * Filter one stdout body in process: no child process, no file, no waiting.
 * @param {string} body - the stdout text.
 * @param {{stripAnsi?: boolean, dropProgress?: boolean, dedupe?: boolean, maxLines?: number, headLines?: number, tailLines?: number}} options - filter switches.
 * @returns {{text: string, elidedLines: number}} the filtered body and how many lines were elided.
 */
export function filterBody(body, options = {}) {
  const { stripAnsi = true, dropProgress = true, dedupe = true, maxLines = DEFAULT_MAX_LINES, headLines = DEFAULT_HEAD_LINES, tailLines = DEFAULT_TAIL_LINES } = options
  let lines = body.split('\n')
  if (stripAnsi) lines = lines.map((line) => line.replace(ANSI, ''))
  if (dropProgress) {
    lines = lines.map((line) => {
      const segments = line.split('\r').filter((segment) => segment.length > 0)
      return segments.length > 0 ? segments[segments.length - 1] : ''
    }).filter((line) => !PROGRESS_LINE.test(line))
  }
  const collapsed = []
  for (const line of lines) {
    if (line.trim() === '' && collapsed.at(-1)?.trim() === '') continue
    collapsed.push(line)
  }
  lines = collapsed
  if (dedupe) {
    const kept = []
    let run = 1
    for (let index = 1; index <= lines.length; index++) {
      if (index < lines.length && lines[index] === lines[index - 1]) {
        run += 1
        continue
      }
      kept.push(run > 1 ? `${lines[index - 1]}  (x${run})` : lines[index - 1])
      run = 1
    }
    lines = kept
  }
  let elidedLines = 0
  if (lines.length > maxLines) {
    elidedLines = lines.length - headLines - tailLines
    lines = [...lines.slice(0, headLines), `[... ${elidedLines} lines elided ...]`, ...lines.slice(-tailLines)]
  }
  return { text: lines.join('\n'), elidedLines }
}

/**
 * Run one `rtk pipe` filter in a child process, feeding it `body` on stdin.
 * C3: this is the single external program a long result may start, and
 * only after the command and the output shape both matched.
 * @param {string} filter - one of `SEMANTIC_FILTERS`' rtk names.
 * @param {string} body - the stdout text to compress.
 * @param {number} timeoutMs - kill the child after this long.
 * @returns {Promise<{ok: true, text: string} | {ok: false, reason: string}>} the filtered text, or why it was refused.
 */
export function pipeThroughRtk(filter, body, timeoutMs) {
  return new Promise((resolve) => {
    let child
    try {
      const timeout = Math.max(1, Math.min(DEFAULT_PIPE_TIMEOUT_MS, Math.floor(timeoutMs || DEFAULT_PIPE_TIMEOUT_MS)))
      child = execFile('rtk', ['pipe', '-f', filter], { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
        if (error) return resolve({ ok: false, reason: `rtk pipe failed: ${error.message}` })
        if (stdout.length === 0) return resolve({ ok: false, reason: 'rtk pipe returned nothing' })
        resolve({ ok: true, text: stdout })
      })
    } catch (error) {
      return resolve({ ok: false, reason: `rtk pipe spawn failed: ${String(error)}` })
    }
    child.on('error', (error) => resolve({ ok: false, reason: `rtk pipe spawn failed: ${error.message}` }))
    child.stdin?.on('error', () => {})
    child.stdin?.end(body)
  })
}

/**
 * Filters whose `rtk pipe` output is really shorter than the input. C7: the
 * passthrough ones (grep, rg, go-test, tsc, mypy, ruff-check, git-status)
 * measured equal in and out, so they are not called at all.
 * Each entry: a command regex, an output-shape regex that must both match
 * before the child is started (C6), and whether it may run on a failed
 * command, whose stderr and exit code are kept verbatim either way (C5).
 */
export const SEMANTIC_FILTERS = {
  'cargo-test': { command: /(?:^|[;&|\s])cargo\s+test\b/, shape: /^\s*(?:test [\w:[\]<>]+ \.\.\. |test result:|running \d+ tests?|\s+Running |\s+Compiling )/m, onFailure: true },
  pytest: { command: /(?:^|[;&|\s])(?:pytest|py\.test|-m\s+pytest)\b/, shape: /^=+ .*test session starts =+|^collected \d+ items?|^_{3,} .* _{3,}$/m, onFailure: true },
  'git-diff': { command: /(?:^|[;&|(])\s*git\s+(?:-C\s+\S+\s+|-c\s+\S+\s+|--[a-z-]+(?:=\S+)?\s+)*diff\b/, shape: /^diff --git |^@@ -\d+/m, onFailure: true },
  // 'git-log' is deliberately not offered: measured on a repo whose commits
  // carry multi-paragraph bodies, rtk prints a few body lines of the newest
  // commit with no hash, author, or date — less useful than the generic filter.
  // 'git-log': { command: /(?:^|[;&|(])\s*git\s+(?:-C\s+\S+\s+|-c\s+\S+\s+|--[a-z-]+(?:=\S+)?\s+)*log\b/, shape: /^commit [0-9a-f]{7,40}/m, onFailure: false },
  find: { command: /(?:^|[;&|\s])(?:find|fd)\s+\S/, shape: /(?:^|\n)(?:\.\/)?[^\s]+\.[A-Za-z0-9]{1,6}\s*(?=\n|$)/, minLines: 5, onFailure: false },
  vitest: { command: /(?:^|[;&|\s])(?:vitest\b|npx\s+vitest\b|pnpm\s+(?:run\s+)?test\b|npm\s+test\b|node_modules\.bin\/vitest\b)/, shape: /^\s*[✓×✗↓] |^\s*(?:Test Files|Tests)\s+\d/m, onFailure: false },
}

/**
 * Choose the one semantic filter for a long stdout body, or null.
 * C6: the command must name the tool and the output must look like that
 * tool's output; a failed command is refused unless the filter is marked
 * safe for failure output.
 * @param {string} command - the command the model wrote.
 * @param {string} body - the stdout body after `splitTail`.
 * @param {boolean} failed - whether the command exited non-zero.
 * @param {string[]} [allowed] - filter names the user kept enabled.
 * @returns {string | null} the rtk filter name, or null when none applies.
 */
export function pickFilter(command, body, failed = false, allowed) {
  const cmd = typeof command === 'string' ? command : ''
  if (cmd.length === 0 || body.length === 0) return null
  for (const [name, rule] of Object.entries(SEMANTIC_FILTERS)) {
    if (allowed !== undefined && !allowed.includes(name)) continue
    if (failed && !rule.onFailure) continue
    if (!rule.command.test(cmd)) continue
    if (!rule.shape.test(body)) continue
    if (rule.minLines !== undefined && body.split('\n').filter((line) => rule.shape.test(line)).length < rule.minLines) continue
    return name
  }
  return null
}

/**
 * Whether a semantic result is worth keeping: shorter than the input, and
 * C6: not a passthrough (rtk prints the body unchanged when it has nothing
 * to compress).
 * @param {string} before - the stdout body handed to rtk.
 * @param {string} after - what rtk printed.
 * @returns {boolean} true when the result really replaces the body.
 */
export function isUsefulSemantic(before, after) {
  if (after.length === 0) return false
  return after.length < before.length * 0.9
}

/**
 * C5: classify compiler failures for callers. The hook bypasses all failures.
 * @param {string} body - the stdout body.
 * @param {boolean} failed - whether the command exited non-zero.
 * @returns {boolean} true for a detected non-test failure.
 */
export function isUnsafeFailure(body, failed) {
  if (!failed) return false
  return /error\[E\d+\]|could not compile|^error: (?!test failed)/m.test(body)
}

/**
 * Build the filtered value for a shell result whose `value` carries the
 * canonical text. A program calling a shell tool receives this value, not
 * the rendered content, so the body must be shortened here as well.
 * C5: `stderr`, `exitCode`, `signal`, and `sandbox` are copied unchanged.
 * @param {unknown} value - the tool result's canonical value.
 * @param {string} filtered - the filtered stdout text.
 * @returns {unknown} the value with a shortened stdout, or the original value.
 */
function withFilteredStdout(value, filtered) {
  if (typeof value !== 'object' || value === null) return value
  const stdout = value.stdout
  if (typeof stdout !== 'object' || stdout === null || typeof stdout.text !== 'string') return value
  return { ...value, stdout: { ...stdout, text: filtered } }
}

/**
 * Whether `withFilteredStdout` can shorten this value at all. C2: the
 * original is saved only when the result is really replaced, so no spill
 * file is written that nothing points at.
 * @param {unknown} value - the tool result's canonical value.
 * @returns {boolean} true when the value carries a `stdout.text` string.
 */
function isFilterable(value) {
  return typeof value === 'object' && value !== null && typeof value.stdout?.text === 'string'
}

/**
 * Filter shell tool results after the command has run. C1: the command is
 * never changed, so the log and the card show what really ran. C3: no child
 * process is started for short output; one `rtk pipe` may run for long
 * output that matched a known command. C4: both the rendered content and
 * the canonical value are shortened, because a program receives the value.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {Record<string, unknown>} [config] - the plugin row's config.
 * @returns {AsyncGenerator<() => void, void, void>} the listener disposer.
 */
export async function* apply(ctx, config = {}) {
  const toolSet = new Set(field(config, 'tools', 'array', DEFAULT_TOOLS))
  const minChars = field(config, 'minChars', 'number', DEFAULT_MIN_CHARS)
  const spill = field(config, 'spill', 'boolean', true)
  const spillMinBytes = field(config, 'spillMinBytes', 'number', DEFAULT_SPILL_MIN_BYTES)
  const logStats = field(config, 'logStats', 'boolean', false)
  const semantic = field(config, 'semantic', 'boolean', true)
  const semanticFilters = field(config, 'semanticFilters', 'array', Object.keys(SEMANTIC_FILTERS))
  const pipeTimeoutMs = field(config, 'pipeTimeoutMs', 'number', DEFAULT_PIPE_TIMEOUT_MS)
  const options = {
    stripAnsi: field(config, 'stripAnsi', 'boolean', true),
    dropProgress: field(config, 'dropProgress', 'boolean', true),
    dedupe: field(config, 'dedupe', 'boolean', true),
    maxLines: field(config, 'maxLines', 'number', DEFAULT_MAX_LINES),
    headLines: field(config, 'headLines', 'number', DEFAULT_HEAD_LINES),
    tailLines: field(config, 'tailLines', 'number', DEFAULT_TAIL_LINES),
  }
  let filtered = 0
  let savedChars = 0
  let semanticHits = 0
  let pipeMsTotal = 0

  const dispose = ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      if (decision.kind !== 'accept') return decision
      if (!toolSet.has(exec.name) || result.isError === true) return decision
      const startedAt = performance.now()
      const value = result.value
      // C5: bypass both semantic and generic filtering on failure.
      if (!isFilterable(value) || value.exitCode !== 0 || value.signal != null ||
          value.timedOut || value.stopped !== undefined || value.sandbox?.denied) return decision
      const owner = exec.agent?.session?.header?.id
      if (!spill || !owner) return decision
      const content = decision.content ?? result.content
      if (!Array.isArray(content) || content.some((block) => block.type !== 'text')) return decision
      const text = content.map((block) => block.text).join('')
      if (text.length < minChars) return decision
      const command = exec.arguments?.command
      const cargo = typeof command === 'string' && SEMANTIC_FILTERS['cargo-test'].command.test(command)
      const head = cargo ? value.stdout.text : splitTail(text).head
      if (head.length < minChars) return decision
      const store = ctx.get('spillStore')
      if (!store?.saveText) return decision
      const filterName = semantic ? pickFilter(command, head, false, semanticFilters) : null
      let outcome
      let via = 'generic'
      if (cargo) {
        // C6: never let the generic line cap remove Cargo diagnostics.
        if (filterName !== 'cargo-test' || !text.startsWith(head)) return decision
        outcome = { text: filterCargoTests(head), elidedLines: 0 }
        via = filterName
      } else if (filterName !== null) {
        const started = Date.now()
        const piped = await pipeThroughRtk(filterName, head, pipeTimeoutMs)
        pipeMsTotal += Date.now() - started
        if (piped.ok && isUsefulSemantic(head, piped.text)) {
          outcome = { text: piped.text.replace(/\n+$/, ''), elidedLines: 0 }
          via = filterName
        }
      }
      if (outcome === undefined) outcome = filterBody(head, options)
      if (outcome.text === head) return decision
      const removed = head.length - outcome.text.length
      // C2: below the spill threshold keep the original instead.
      if (!outcome.elidedLines && Buffer.byteLength(head) - Buffer.byteLength(outcome.text) < spillMinBytes) return decision
      const deadline = cargo ? startedAt + CARGO_BUDGET_MS : undefined
      const ref = await saveWithinBudget(store, {
        owner: { sessionId: owner },
        source: { kind: 'tool', toolName: exec.name, callId: exec.callId, label: 'result' },
        suggestedName: `${exec.name}.txt`,
        content: text,
      }, deadline)
      if (!ref?.locator?.trim() || (cargo && performance.now() >= deadline)) return decision
      const notice = `[rtk filter: ${head.length} -> ${outcome.text.length} chars${outcome.elidedLines > 0 ? `, ${outcome.elidedLines} lines elided` : ''}${via === 'generic' ? '' : ` (${via})`}. Full output: ${ref.locator}. ${ref.retrievalHint ?? ''}]`
      // The preserved tail is not copied into the value: the renderer rebuilds
      // the stderr section, truncation notice, sandbox notice, and exit-status
      // line from the value's own fields, so copying them would duplicate them.
      const filteredText = outcome.text + (outcome.text && !outcome.text.endsWith('\n') ? '\n' : '') + notice
      if (via !== 'generic') semanticHits += 1
      filtered += 1
      savedChars += Math.max(0, removed)
      if (logStats) ctx.logger.info(`dsh-rtk: ${exec.name}: ${head.length} -> ${outcome.text.length} chars via ${via}, ${outcome.elidedLines} lines elided`)
      // C4: a program receives the canonical value, and the pipeline refuses a
      // decision carrying both value and content. Replacing the value makes the
      // pipeline re-render the content from it, so both paths see the short text.
      return { kind: 'accept', value: withFilteredStdout(value, filteredText) }
    } catch (error) {
      ctx.logger.warn(`dsh-rtk: keeping the unfiltered result: ${String(error)}`)
      return decision
    }
  })

  ctx.logger.info(`dsh-rtk: filtering ${[...toolSet].join(', ') || '(no tools)'} results over ${minChars} chars${semantic ? ` with filters (${semanticFilters.join(', ')})` : ''}`)
  yield () => {
    dispose()
    ctx.logger.info(`dsh-rtk: stopped after ${filtered} filtered results, ${savedChars} chars removed, ${semanticHits} semantic hits (rtk pipe: ${pipeMsTotal}ms total)`)
  }
}
