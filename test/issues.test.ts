import { describe, expect, test } from 'claude-code/testing'

import {
  FRESH_MS,
  GH_ENV,
  MIN_GAP_MS,
  finishIssues,
  gitHubRepoOf,
  initialIssuesFlow,
  isIssueAction,
  isIssueCount,
  issuesArgv,
  issuesStoreKey,
  issuesText,
  originRepo,
  parseIssueCount,
  planIssues,
  requestIssues,
  type IssuesFlow,
} from '../src/issues.ts'

const REPO = { owner: 'rogadev', name: 'paceline' }

describe('gitHubRepoOf', () => {
  const cases: [string, string][] = [
    ['https://github.com/rogadev/paceline.git', 'rogadev/paceline'],
    ['https://github.com/rogadev/paceline', 'rogadev/paceline'],
    ['https://github.com/rogadev/paceline/', 'rogadev/paceline'],
    ['https://user@github.com/rogadev/paceline.git', 'rogadev/paceline'],
    ['git@github.com:rogadev/paceline.git', 'rogadev/paceline'],
    ['ssh://git@github.com/rogadev/paceline.git', 'rogadev/paceline'],
    ['ssh://git@github.com:22/rogadev/paceline', 'rogadev/paceline'],
    ['git://github.com/rogadev/paceline.git', 'rogadev/paceline'],
    ['https://GitHub.com/Rogadev/Pace.Line_2-x.git', 'Rogadev/Pace.Line_2-x'],
  ]
  for (const [url, want] of cases) {
    test(url, () => {
      const repo = gitHubRepoOf(url)
      expect(repo && `${repo.owner}/${repo.name}`).toBe(want)
    })
  }

  test('anything but a github.com repository is null', () => {
    for (const url of [
      'https://gitlab.com/rogadev/paceline.git',
      'https://github.example.com/rogadev/paceline.git',
      'https://github.com.evil.io/rogadev/paceline.git',
      'https://github.com/rogadev',
      'https://github.com/rogadev/paceline/tree/main',
      '/srv/git/paceline.git',
      '',
    ]) {
      expect(gitHubRepoOf(url)).toBe(null)
    }
  })

  test('an owner or name that breaks GitHub rules is null', () => {
    expect(gitHubRepoOf('https://github.com/-rogadev/paceline')).toBe(null)
    expect(gitHubRepoOf('https://github.com/roga_dev/paceline')).toBe(null)
    expect(gitHubRepoOf('https://github.com/' + 'a'.repeat(40) + '/paceline')).toBe(null)
    expect(gitHubRepoOf('https://github.com/rogadev/..')).toBe(null)
    expect(gitHubRepoOf('https://github.com/rogadev/pace%20line')).toBe(null)
    expect(gitHubRepoOf('https://github.com/rogadev/pace line')).toBe(null)
  })
})

describe('originRepo', () => {
  test("takes origin's first url", () => {
    const config = [
      '[core]',
      '\trepositoryformatversion = 0',
      '[remote "upstream"]',
      '\turl = https://github.com/anthropics/claude-code.git',
      '[remote "origin"]',
      '\tfetch = +refs/heads/*:refs/remotes/origin/*',
      '\turl = https://github.com/rogadev/paceline.git',
      '\turl = https://github.com/rogadev/other.git',
      '[branch "dev"]',
      '\tremote = origin',
    ].join('\r\n')
    expect(originRepo(config)).toEqual(REPO)
  })

  test('reads a quoted url and a section header in any case', () => {
    expect(originRepo('[Remote "origin"]\n  URL = "git@github.com:rogadev/paceline.git"\n')).toEqual(REPO)
  })

  test('null with no origin, or an origin that is not GitHub', () => {
    expect(originRepo('[remote "upstream"]\n\turl = https://github.com/rogadev/paceline.git\n')).toBe(null)
    expect(originRepo('[remote "origin"]\n\turl = https://gitlab.com/rogadev/paceline.git\n')).toBe(null)
    expect(originRepo('[remote "origin"]\n[branch "x"]\n\turl = https://github.com/rogadev/paceline.git\n')).toBe(
      null,
    )
    expect(originRepo('')).toBe(null)
  })
})

describe('the gh call', () => {
  test('passes the owner and name as string variables, never in the query, pinned to github.com', () => {
    const argv = issuesArgv(REPO)
    expect(argv.slice(0, 4)).toEqual(['api', 'graphql', '--hostname', 'github.com'])
    expect(argv).toContain('owner=rogadev')
    expect(argv).toContain('name=paceline')
    expect(argv[argv.indexOf('owner=rogadev') - 1]).toBe('-f')
    expect(argv[argv.indexOf('name=paceline') - 1]).toBe('-f')
    const query = argv.find(a => a.startsWith('query='))!
    expect(query.includes('rogadev')).toBe(false)
    expect(query.includes('issues(states:OPEN){totalCount}')).toBe(true)
  })

  test('turns off prompts and update checks', () => {
    expect(GH_ENV.GH_PROMPT_DISABLED).toBe('1')
    expect(GH_ENV.GH_NO_UPDATE_NOTIFIER).toBe('1')
  })

  test('reads the count from the answer', () => {
    expect(parseIssueCount('{"data":{"repository":{"issues":{"totalCount":12}}}}')).toBe(12)
    expect(parseIssueCount('{"data":{"repository":{"issues":{"totalCount":0}}}}\n')).toBe(0)
    expect(parseIssueCount('{"data":{"repository":{"issues":{"totalCount":5000000}}}}')).toBe(999_999)
  })

  test('anything else reads as no count', () => {
    for (const out of [
      '{"data":{"repository":null},"errors":[{"type":"NOT_FOUND"}]}',
      '{"data":{"repository":{"issues":{"totalCount":-1}}}}',
      '{"data":{"repository":{"issues":{"totalCount":1.5}}}}',
      '{"data":{"repository":{"issues":{"totalCount":"12"}}}}',
      'null',
      'not json',
      '',
    ]) {
      expect(parseIssueCount(out)).toBe(null)
    }
  })
})

describe('the store', () => {
  test('keys a repository in lower case', () => {
    expect(issuesStoreKey({ owner: 'Rogadev', name: 'PaceLine' })).toBe('issues:rogadev/paceline')
  })

  test('takes only a well-formed count', () => {
    expect(isIssueCount({ count: 3, atMs: 1 })).toBe(true)
    expect(isIssueCount({ count: -1, atMs: 1 })).toBe(false)
    expect(isIssueCount({ count: 3 })).toBe(false)
    expect(isIssueCount({ count: '3', atMs: 1 })).toBe(false)
    expect(isIssueCount(null)).toBe(false)
  })
})

describe('isIssueAction', () => {
  test('shell commands that open, close, list, or search issues, or merge a pull request', () => {
    for (const command of [
      'gh issue close 12',
      'gh issue create --title x --body-file b.md',
      'gh issue reopen 3',
      'gh issue list --state open',
      'gh search issues "flaky test" --repo rogadev/paceline',
      'gh pr merge 40 --squash',
      'cd repo && gh issue close 12 --comment "done"',
      'gh.exe issue close 12',
      '(gh issue list)',
    ]) {
      expect(isIssueAction('Bash', command)).toBe(true)
      expect(isIssueAction('PowerShell', command)).toBe(true)
    }
  })

  test('other commands are not', () => {
    for (const command of [
      'gh issue view 12',
      'gh pr list',
      'git commit -m "gh issue close 12"',
      'echo high issue close',
      'ls',
    ]) {
      expect(isIssueAction('Bash', command)).toBe(false)
    }
    expect(isIssueAction('Bash', undefined)).toBe(false)
    expect(isIssueAction('Read', 'gh issue close 12')).toBe(false)
  })

  test("a GitHub MCP server's issue and merge tools", () => {
    expect(isIssueAction('mcp__github__issue_write', undefined)).toBe(true)
    expect(isIssueAction('mcp__github__search_issues', undefined)).toBe(true)
    expect(isIssueAction('mcp__plugin_github_github__merge_pull_request', undefined)).toBe(true)
    expect(isIssueAction('mcp__github__get_file_contents', undefined)).toBe(false)
    expect(isIssueAction('mcp__linear__create_issue', undefined)).toBe(false)
  })
})

describe('planIssues', () => {
  const KEY = 'issues:rogadev/paceline'
  const NOW = 10_000_000

  // Plans, then applies `finishIssues` when a fetch started, as the hooks module does once it settles.
  function settle(flow: IssuesFlow, nowMs: number, stored: { count: number; atMs: number } | null = null) {
    const plan = planIssues(flow, KEY, stored, nowMs)
    return { started: plan.start, flow: plan.start ? finishIssues(plan.next) : plan.next }
  }

  test('fetches once when a session first sees a repository', () => {
    const first = settle(initialIssuesFlow(), NOW)
    expect(first.started).toBe(true)
    expect(settle(first.flow, NOW + 15_000).started).toBe(false)
    expect(settle(first.flow, NOW + 3 * 3_600_000).started).toBe(false)
  })

  test("skips the first fetch when another session's stored count is fresh", () => {
    expect(settle(initialIssuesFlow(), NOW, { count: 4, atMs: NOW - FRESH_MS + 1 }).started).toBe(false)
    expect(settle(initialIssuesFlow(), NOW, { count: 4, atMs: NOW - FRESH_MS }).started).toBe(true)
  })

  test('a requested recheck fetches, at most once per gap', () => {
    const first = settle(initialIssuesFlow(), NOW)
    const asked = requestIssues(first.flow)
    expect(settle(asked, NOW + MIN_GAP_MS - 1).started).toBe(false)
    const second = settle(asked, NOW + MIN_GAP_MS)
    expect(second.started).toBe(true)
    expect(settle(second.flow, NOW + 2 * MIN_GAP_MS).started).toBe(false)
  })

  test('a burst of requests inside the gap costs one fetch', () => {
    let flow = settle(initialIssuesFlow(), NOW).flow
    let fetches = 0
    for (let t = NOW + 1000; t < NOW + MIN_GAP_MS + 5000; t += 1000) {
      flow = requestIssues(flow)
      const step = settle(flow, t)
      if (step.started) fetches++
      flow = step.flow
    }
    expect(fetches).toBe(1)
  })

  test('never starts a second fetch while one runs, and keeps a request made meanwhile', () => {
    const running = planIssues(initialIssuesFlow(), KEY, null, NOW).next
    const asked = requestIssues(running)
    expect(planIssues(asked, KEY, null, NOW + MIN_GAP_MS).start).toBe(false)
    const done = finishIssues(planIssues(asked, KEY, null, NOW + MIN_GAP_MS).next)
    expect(planIssues(done, KEY, null, NOW + MIN_GAP_MS).start).toBe(true)
  })

  test('a failed fetch is not retried until the next request', () => {
    const failed = settle(initialIssuesFlow(), NOW).flow
    expect(settle(failed, NOW + 10 * MIN_GAP_MS).started).toBe(false)
    expect(settle(requestIssues(failed), NOW + 10 * MIN_GAP_MS).started).toBe(true)
  })

  test('a different repository starts over; no repository draws nothing and fetches nothing', () => {
    const first = settle(initialIssuesFlow(), NOW).flow
    expect(planIssues(first, 'issues:rogadev/orc-pack', null, NOW + 1).start).toBe(true)
    const none = planIssues(requestIssues(first), null, null, NOW + MIN_GAP_MS)
    expect(none.start).toBe(false)
    expect(none.next.requested).toBe(false)
  })
})

describe('issuesText', () => {
  test('puts the count in for every %n', () => {
    expect(issuesText('%n open', 12)).toBe('12 open')
    expect(issuesText('still %n issues open', 1)).toBe('still 1 issues open')
    expect(issuesText('%n/%n', 0)).toBe('0/0')
  })
})
