import { describe, expect, it } from 'vitest'
import type { TriadDagNode, TriadDagTemplate } from './triad-dag-contract'
import type { TriadDagNodeRuntimePayload } from './triad-phase2-channels'
import {
  deriveConfirmedFinishedNodes,
  deriveTriadDagRunStatus,
  normalizeTriadDagRunRecord,
  prepareTriadDagResumeStates,
  TRIAD_DAG_RUN_GOAL_MAX_CHARS,
  TRIAD_DAG_RUN_HISTORY_VERSION,
  upsertTriadDagRunHistory
} from './triad-dag-run-history'
import type { TriadDagRunRecord } from './triad-dag-run-history'

const template: TriadDagTemplate = {
  version: 1,
  id: 'tpl',
  name: 'Template',
  maxConcurrency: 2,
  nodes: [
    { id: 'plan', label: 'Plan', kind: 'agent', agent: 'coordinator', dependsOn: [] },
    { id: 'build', label: 'Build', kind: 'agent', agent: 'executor', dependsOn: ['plan'] }
  ]
}

const emptyTemplate: TriadDagTemplate = {
  ...template,
  id: 'empty',
  name: 'Empty',
  nodes: []
}

const node = (id: string): TriadDagNode => ({ id, label: id, kind: 'gate', dependsOn: [] })
const resumeTemplate: TriadDagTemplate = {
  ...template,
  id: 'resume',
  name: 'Resume',
  nodes: ['done', 'gate', 'failed', 'cancelled', 'running', 'pending', 'missing'].map(node)
}
const payload = (
  nodeId: string,
  status: TriadDagNodeRuntimePayload['status'],
  attemptCount: number,
  extra: Partial<TriadDagNodeRuntimePayload> = {}
): TriadDagNodeRuntimePayload => ({ nodeId, status, attemptCount, ...extra })
const state = (
  nodeId: string,
  status: TriadDagNodeRuntimePayload['status'],
  attemptCount = 1
): TriadDagNodeRuntimePayload => payload(nodeId, status, attemptCount)

const validRaw = () => ({
  version: TRIAD_DAG_RUN_HISTORY_VERSION,
  runId: ' run-1 ',
  projectId: ' proj-1 ',
  templateSnapshot: template,
  runGoal: 'Ship the run history contract.',
  status: 'paused',
  states: [
    {
      nodeId: 'plan',
      status: 'completed',
      attemptCount: 1,
      deliveryStatus: 'journaled',
      operationId: ' op-1 ',
      reason: ' ok '
    },
    { nodeId: 'build', status: 'pending', attemptCount: 0 }
  ],
  nodeSummaries: { plan: 'done' },
  nodeWorktreeIds: { build: 'wt-build' },
  nodeSessionIds: { plan: 'sess-plan' },
  loopCounts: { retry: 2 },
  durationsMs: { plan: 120, build: 0 },
  createdAt: 100,
  updatedAt: 200
})

function record(runId: string, updatedAt: number): TriadDagRunRecord {
  return {
    version: 1,
    runId,
    templateId: template.id,
    templateName: template.name,
    templateSnapshot: template,
    runGoal: '',
    status: 'paused',
    states: [],
    nodeSummaries: {},
    nodeWorktreeIds: {},
    nodeSessionIds: {},
    loopCounts: {},
    durationsMs: {},
    createdAt: 1,
    updatedAt
  }
}

describe('deriveTriadDagRunStatus', () => {
  it('returns paused for empty templates and treats missing states as pending', () => {
    expect(deriveTriadDagRunStatus(emptyTemplate, [])).toBe('paused')
    expect(deriveTriadDagRunStatus(template, [state('plan', 'completed')])).toBe('paused')
  })

  it('derives running, paused, completed and failed across every node', () => {
    const run = (status: TriadDagNodeRuntimePayload['status'], attempts = 1) =>
      deriveTriadDagRunStatus(template, [
        state('plan', 'completed'),
        state('build', status, attempts)
      ])
    expect(run('running')).toBe('running')
    expect(run('awaiting_gate')).toBe('paused')
    expect(run('completed', 2)).toBe('completed')
    expect(run('failed', 2)).toBe('failed')
    const cancelled = deriveTriadDagRunStatus(template, [
      state('plan', 'cancelled', 0),
      state('build', 'pending', 0)
    ])
    expect(cancelled).toBe('failed')
  })
})

describe('normalizeTriadDagRunRecord', () => {
  it('normalizes valid records, falls back template meta and derives status', () => {
    const result = normalizeTriadDagRunRecord(validRaw())
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(result.value).toMatchObject({
      version: 1,
      runId: 'run-1',
      projectId: 'proj-1',
      templateId: 'tpl',
      templateName: 'Template',
      runGoal: 'Ship the run history contract.',
      status: 'paused',
      nodeSummaries: { plan: 'done' },
      nodeWorktreeIds: { build: 'wt-build' },
      nodeSessionIds: { plan: 'sess-plan' },
      loopCounts: { retry: 2 },
      durationsMs: { plan: 120, build: 0 },
      createdAt: 100,
      updatedAt: 200
    })
    expect(result.value.states).toEqual([
      {
        nodeId: 'plan',
        status: 'completed',
        attemptCount: 1,
        deliveryStatus: 'journaled',
        operationId: 'op-1',
        reason: 'ok'
      },
      { nodeId: 'build', status: 'pending', attemptCount: 0 }
    ])
  })

  it('dedupes states by last write and truncates long goals by code point', () => {
    const raw = {
      ...validRaw(),
      projectId: '   ',
      templateId: ' custom-template ',
      templateName: '  ',
      runGoal: '😀'.repeat(TRIAD_DAG_RUN_GOAL_MAX_CHARS + 1),
      states: [
        { nodeId: 'plan', status: 'failed', attemptCount: 0 },
        { nodeId: 'plan', status: 'completed', attemptCount: 2 },
        { nodeId: 'build', status: 'completed', attemptCount: 1 }
      ]
    }
    const result = normalizeTriadDagRunRecord(raw)
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect('projectId' in result.value).toBe(false)
    expect(result.value.templateId).toBe('custom-template')
    expect(result.value.templateName).toBe('Template')
    expect(result.value.status).toBe('completed')
    expect(Array.from(result.value.runGoal)).toHaveLength(TRIAD_DAG_RUN_GOAL_MAX_CHARS)
    expect(result.value.states).toEqual([
      { nodeId: 'plan', status: 'completed', attemptCount: 2 },
      { nodeId: 'build', status: 'completed', attemptCount: 1 }
    ])
  })

  it('rejects invalid versions, ids, templates, states and fields', () => {
    expect(normalizeTriadDagRunRecord(null).ok).toBe(false)
    expect(normalizeTriadDagRunRecord({ ...validRaw(), version: 2 })).toMatchObject({
      ok: false,
      code: 'dag_run_unsupported_version'
    })
    expect(normalizeTriadDagRunRecord({ ...validRaw(), version: '1' })).toMatchObject({
      ok: false,
      code: 'dag_run_invalid_record'
    })
    expect(normalizeTriadDagRunRecord({ ...validRaw(), runId: '   ' })).toMatchObject({
      ok: false,
      code: 'dag_run_invalid_run_id'
    })
    expect(
      normalizeTriadDagRunRecord({
        ...validRaw(),
        templateSnapshot: { ...template, nodes: [] }
      }).ok
    ).toBe(false)
    expect(
      normalizeTriadDagRunRecord({
        ...validRaw(),
        states: [{ nodeId: 'plan', status: 'bogus', attemptCount: 0 }]
      }).ok
    ).toBe(false)
    expect(
      normalizeTriadDagRunRecord({
        ...validRaw(),
        states: [{ nodeId: 'plan', status: 'pending', attemptCount: -1 }]
      }).ok
    ).toBe(false)
    expect(normalizeTriadDagRunRecord({ ...validRaw(), loopCounts: { retry: 1.5 } }).ok).toBe(false)
    expect(normalizeTriadDagRunRecord({ ...validRaw(), durationsMs: { plan: -1 } }).ok).toBe(false)
    expect(normalizeTriadDagRunRecord({ ...validRaw(), createdAt: Infinity }).ok).toBe(false)
  })
})

describe('upsertTriadDagRunHistory', () => {
  it('replaces by runId, sorts stably, truncates, and keeps inputs untouched', () => {
    const original = [record('alpha', 10), record('beta', 20), record('gamma', 20)]
    const incoming = record('alpha', 30)
    const result = upsertTriadDagRunHistory(original, incoming, 2)
    expect(result.map((item) => [item.runId, item.updatedAt])).toEqual([
      ['alpha', 30],
      ['beta', 20]
    ])
    expect(original.map((item) => [item.runId, item.updatedAt])).toEqual([
      ['alpha', 10],
      ['beta', 20],
      ['gamma', 20]
    ])
    expect(result[0]).not.toBe(incoming)
    const tied = upsertTriadDagRunHistory([], record('zeta', 5), 50)
    const tiedTwo = upsertTriadDagRunHistory(tied, record('alpha', 5), 50)
    expect(tiedTwo.map((item) => item.runId)).toEqual(['alpha', 'zeta'])
  })
})

describe('prepareTriadDagResumeStates', () => {
  it('preserves done states, resets active states, keeps pending attempts and fills defaults', () => {
    const done = payload('done', 'completed', 2, {
      deliveryStatus: 'journaled',
      operationId: 'op-done',
      reason: 'kept'
    })
    const gate = payload('gate', 'awaiting_gate', 1, {
      deliveryStatus: 'queued',
      operationId: 'op-gate'
    })
    const states = [
      done,
      gate,
      payload('failed', 'failed', 1, {
        deliveryStatus: 'not-delivered',
        operationId: 'op-failed',
        reason: 'bad'
      }),
      payload('cancelled', 'cancelled', 0, { operationId: 'op-cancelled' }),
      payload('running', 'running', 3, { reason: 'stale' }),
      payload('pending', 'pending', 2, {
        deliveryStatus: 'queued',
        operationId: 'op-pending',
        reason: 'dirty'
      })
    ]
    expect(prepareTriadDagResumeStates(resumeTemplate, states)).toEqual([
      { ...done },
      { ...gate },
      { nodeId: 'failed', status: 'pending', attemptCount: 2 },
      { nodeId: 'cancelled', status: 'pending', attemptCount: 1 },
      { nodeId: 'running', status: 'pending', attemptCount: 4 },
      { nodeId: 'pending', status: 'pending', attemptCount: 2 },
      { nodeId: 'missing', status: 'pending', attemptCount: 0 }
    ])
  })
})

describe('deriveConfirmedFinishedNodes', () => {
  it('maps completed nodes to trimmed operation ids or done markers', () => {
    expect(
      deriveConfirmedFinishedNodes([
        { nodeId: 'plan', status: 'completed', attemptCount: 1, operationId: ' op-1 ' },
        { nodeId: 'build', status: 'completed', attemptCount: 2 },
        { nodeId: 'review', status: 'completed', attemptCount: 3, operationId: '   ' },
        { nodeId: 'ship', status: 'failed', attemptCount: 1, operationId: 'op-ship' }
      ])
    ).toEqual({ plan: 'op-1', build: 'done', review: 'done' })
  })
})
