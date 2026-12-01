/**
 * The open-issues segment: how many issues are open on the session's GitHub
 * repository, as `12 open`.
 *
 * The count comes from one `gh api graphql` call, made rarely: when a module
 * instance first sees a repository whose stored count is older than
 * {@link FRESH_MS}, and after a tool call that can change the count (see
 * {@link isIssueAction}). Every session on the machine shares the last count
 * per repository through `$.store`, so a count one session fetches shows in
 * the others without a call of their own.
 *
 * This module parses the remote, builds the `gh` arguments, reads the answer,
 * and decides when to fetch. hooks/register.ts runs `gh`, reads the store, and
 * holds the flow; docs/notes.md records why `gh` runs at all.
 */

import { clean } from './sanitize.ts'

/** A GitHub repository, by owner and name, both checked against GitHub's own rules. */
export type GitHubRepo = { owner: string; name: string }

/** A count as the store keeps it: the open issues, and when `gh` reported them, in epoch milliseconds. */
export type IssueCount = { count: number; atMs: number }

/** The text the segment shows when paceline.json doesn't set `issuesFormat`; `%n` is the count. */
export const DEFAULT_ISSUES_FORMAT = '%n open'
/** The longest `issuesFormat` taken, in characters. */
export const MAX_ISSUES_FORMAT_CHARS = 40

/** How old a stored count may be before a module instance that hasn't checked yet fetches again. */
export const FRESH_MS = 10 * 60_000
/** The shortest time between two fetches that tool calls asked for. */
export const MIN_GAP_MS = 30_000
/** How long after an issue action the recheck waits, so a burst of actions costs one call. */
export const DEBOUNCE_MS = 5_000
/** How long one `gh` call may run before it is killed. */
export const GH_TIMEOUT_MS = 5_000

// Counts above this are drawn as this; no repository the segment serves has more.
const MAX_COUNT = 999_999

// GitHub's rules: an owner is 1-39 letters, digits, or hyphens, not starting
// with a hyphen; a repository name is letters, digits, `.`, `_`, and `-`.
const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/
const NAME = /^[A-Za-z0-9._-]{1,100}$/

// https://github.com/o/r, ssh://git@github.com/o/r, git://github.com/o/r, and
// git@github.com:o/r, each with an optional `.git` and trailing slash.
const GITHUB_URL =
  /^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|(?:[^@/:]+@)?github\.com:)([^/]+)\/([^/]+?)(?:\.git)?\/?$/i

const SECTION = /^\s*\[(.*)\]\s*$/
const ORIGIN_SECTION = /^remote\s+"origin"$/i
const URL_LINE = /^\s*url\s*=\s*(.*?)\s*$/i

/**
 * Parses a remote URL into a GitHub repository, or null when it isn't a
 * github.com URL or its owner or name breaks GitHub's rules.
 */
export function gitHubRepoOf(url: string): GitHubRepo | null {
  const m = GITHUB_URL.exec(url.trim())
  if (m === null) return null
  const [, owner, name] = m
  if (!OWNER.test(owner) || !NAME.test(name) || name === '.' || name === '..') return null
  return { owner, name }
}

/**
 * Finds the GitHub repository the `origin` remote points to, from the text of
 * a repository's `config` file.
 *
 * @returns The first `url` of `[remote "origin"]` as a GitHub repository, or null.
 */
export function originRepo(configText: string): GitHubRepo | null {
  let inOrigin = false
  for (const line of configText.split(/\r?\n/)) {
    const section = SECTION.exec(line)
    if (section !== null) {
      inOrigin = ORIGIN_SECTION.test(section[1].trim())
      continue
    }
    const url = inOrigin ? URL_LINE.exec(line) : null
    if (url !== null) return gitHubRepoOf(url[1].replace(/^"(.*)"$/, '$1'))
  }
  return null
}

/** Returns the `$.store` key a repository's count is kept under. GitHub names match in any case. */
export function issuesStoreKey(repo: GitHubRepo): string {
  return `issues:${repo.owner}/${repo.name}`.toLowerCase()
}

/** Checks that a stored value is a count. */
export function isIssueCount(v: unknown): v is IssueCount {
  if (typeof v !== 'object' || v === null) return false
  const { count, atMs } = v as Record<string, unknown>
  return Number.isInteger(count) && (count as number) >= 0 && typeof atMs === 'number' && Number.isFinite(atMs)
}

const QUERY =
  'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){issues(states:OPEN){totalCount}}}'

/**
 * Builds the arguments of the one `gh` call: a GraphQL query for the
 * repository's open-issue count, which leaves out pull requests. The owner and
 * name go in as `-f` string variables, never into the query text, and
 * `--hostname` pins github.com over any `GH_HOST`.
 */
export function issuesArgv(repo: GitHubRepo): string[] {
  return [
    'api',
    'graphql',
    '--hostname',
    'github.com',
    '-f',
    `owner=${repo.owner}`,
    '-f',
    `name=${repo.name}`,
    '-f',
    `query=${QUERY}`,
  ]
}

/** The environment every `gh` call adds to the host's: no prompts, no update checks, no color. */
export const GH_ENV: Readonly<Record<string, string>> = {
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
  NO_COLOR: '1',
}

/**
 * Reads the count from what `gh` printed, or null when the output isn't the
 * query's answer, for example when the repository wasn't found.
 */
export function parseIssueCount(stdout: string): number | null {
  let doc: unknown
  try {
    doc = JSON.parse(stdout)
  } catch {
    return null
  }
  const count = (doc as { data?: { repository?: { issues?: { totalCount?: unknown } } | null } } | null)?.data
    ?.repository?.issues?.totalCount
  return typeof count === 'number' && Number.isInteger(count) && count >= 0 ? Math.min(count, MAX_COUNT) : null
}

// `gh` as a command word, then a subcommand that opens, closes, lists, or
// searches issues, or merges a pull request, which can close issues.
const GH_ISSUE_COMMAND =
  /(?:^|[\s;&|(`])gh(?:\.exe)?\s+(?:issue\s+(?:close|create|new|reopen|delete|transfer|list|ls|status)|search\s+issues|pr\s+merge)\b/
// A GitHub MCP server's issue or merge tool, such as `mcp__github__issue_write`.
const GITHUB_MCP_ISSUE_TOOL = /^mcp__\w*github\w*__\w*(?:issue|merge)/i

/**
 * Checks whether a finished tool call may have changed, or looked at, the
 * repository's open issues: a shell command running `gh issue`, `gh search
 * issues`, or `gh pr merge`, or a GitHub MCP server's issue or merge tool.
 *
 * @param tool - The tool's name.
 * @param command - The call's `command` argument, for the shell tools.
 */
export function isIssueAction(tool: string, command: unknown): boolean {
  if (tool === 'Bash' || tool === 'PowerShell') return typeof command === 'string' && GH_ISSUE_COMMAND.test(command)
  return GITHUB_MCP_ISSUE_TOOL.test(tool)
}

/** When this module instance fetches, by the repository it draws. */
export type IssuesFlow = {
  /** The store key of the repository the latest refresh drew, or null. */
  key: string | null
  /** True once this instance fetched for `key`, or found its stored count fresh. */
  checked: boolean
  /** True while a fetch runs. */
  pending: boolean
  /** True when an issue action asked for a recheck that hasn't started yet. */
  requested: boolean
  /** When the latest fetch started, in epoch milliseconds. */
  lastStartMs: number
}

/** Returns the flow of a module instance that hasn't seen a repository yet. */
export function initialIssuesFlow(): IssuesFlow {
  return { key: null, checked: false, pending: false, requested: false, lastStartMs: -Infinity }
}

/**
 * Decides, for one refresh, whether to start a fetch for the repository under
 * `key`.
 *
 * A new repository, which includes the first refresh after a session starts,
 * fetches unless its stored count is under {@link FRESH_MS} old. Past that,
 * only a requested recheck fetches, at most once per {@link MIN_GAP_MS}. One
 * fetch runs at a time; a failed one isn't retried until the next request.
 *
 * @param key - The repository's store key, or null when the segment doesn't apply.
 * @param stored - The repository's stored count, or null.
 */
export function planIssues(
  flow: IssuesFlow,
  key: string | null,
  stored: IssueCount | null,
  nowMs: number,
): { next: IssuesFlow; start: boolean } {
  if (key === null) return { next: { ...flow, key: null, checked: false, requested: false }, start: false }
  let next = key === flow.key ? flow : { ...flow, key, checked: false, requested: false }
  if (next.pending) return { next, start: false }
  if (!next.checked && stored !== null && nowMs - stored.atMs < FRESH_MS) next = { ...next, checked: true }
  const start = !next.checked || (next.requested && nowMs - next.lastStartMs >= MIN_GAP_MS)
  if (!start) return { next, start: false }
  return { next: { ...next, checked: true, pending: true, requested: false, lastStartMs: nowMs }, start: true }
}

/** Marks that an issue action asked for a recheck. */
export function requestIssues(flow: IssuesFlow): IssuesFlow {
  return { ...flow, requested: true }
}

/** Marks the running fetch done, whatever it found. */
export function finishIssues(flow: IssuesFlow): IssuesFlow {
  return { ...flow, pending: false }
}

/**
 * Reads `issuesFormat` from paceline.json: a string holding `%n`, cleaned and
 * capped at {@link MAX_ISSUES_FORMAT_CHARS} characters, or undefined when the
 * value can't be used.
 */
export function parseIssuesFormat(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const format = clean(v, MAX_ISSUES_FORMAT_CHARS)
  return format.includes('%n') ? format : undefined
}

/** Draws the count through the format, every `%n` replaced. */
export function issuesText(format: string, count: number): string {
  return format.replaceAll('%n', String(count))
}
