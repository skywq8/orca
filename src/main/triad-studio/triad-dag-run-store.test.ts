import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDefaultTriadDagTemplate } from '../../shared/triad-studio/triad-dag-contract'
import {
  TRIAD_DAG_RUN_HISTORY_VERSION,
  type TriadDagRunRecord
} from '../../shared/triad-studio/triad-dag-run-history'
import type { TriadDagNodeRuntimePayload } from '../../shared/triad-studio/triad-phase2-channels'
import { createTriadDagRunStore } from './triad-dag-run-store'

const tempDirs: string[] = []
const template = createDefaultTriadDagTemplate()

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

function makeRecord(runId: string, projectId?: string, updatedAt = 1000): TriadDagRunRecord {
  return {
    version: TRIAD_DAG_RUN_HISTORY_VERSION,
    runId,
    ...(projectId === undefined ? {} : { projectId }),
    templateId: template.id,
    templateName: template.name,
    templateSnapshot: template,
    runGoal: `Goal ${runId}`,
    status: 'paused',
    states: template.nodes.map((node): TriadDagNodeRuntimePayload => ({
      nodeId: node.id,
      status: 'pending',
      attemptCount: 0
    })),
    nodeSummaries: {},
    nodeWorktreeIds: {},
    nodeSessionIds: {},
    loopCounts: {},
    durationsMs: {},
    createdAt: 1000,
    updatedAt
  }
}

describe('createTriadDagRunStore', () => {
  it('saves atomically and loads records across store instances', async () => {
    const dir = await makeTempDir('triad-dag-runs-')
    const file = join(dir, 'runs.json')
    const store = createTriadDagRunStore(file)
    const record = makeRecord('run-1', 'proj-a')
    expect(await store.saveRun(record)).toMatchObject({
      ok: true,
      value: { runId: 'run-1', projectId: 'proj-a', updatedAt: 1000 }
    })
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([record])
    expect(await readdir(dir)).toEqual(['runs.json'])
    expect(await createTriadDagRunStore(file).loadRuns()).toEqual({
      ok: true,
      runs: [record],
      warnings: []
    })
  })

  it('filters loaded runs by trimmed project id', async () => {
    const dir = await makeTempDir('triad-dag-runs-')
    const store = createTriadDagRunStore(join(dir, 'runs.json'))
    await store.saveRun(makeRecord('run-a', 'proj-a', 1001))
    await store.saveRun(makeRecord('run-b', 'proj-b', 1002))
    await store.saveRun(makeRecord('run-c', undefined, 1003))
    expect(await store.loadRuns('  proj-a  ')).toEqual({
      ok: true,
      runs: [makeRecord('run-a', 'proj-a', 1001)],
      warnings: []
    })
    const all = await store.loadRuns()
    expect(all.ok).toBe(true)
    expect(all.runs.map((run) => run.runId)).toEqual(['run-c', 'run-b', 'run-a'])
  })

  it('degrades corrupt and partially invalid JSON with warnings', async () => {
    const dir = await makeTempDir('triad-dag-runs-')
    const file = join(dir, 'runs.json')
    await writeFile(file, '{ not valid json', 'utf8')
    const corruptStore = createTriadDagRunStore(file)
    const corrupt = await corruptStore.loadRuns()
    expect(corrupt.ok).toBe(false)
    expect(corrupt.runs).toEqual([])
    expect(corrupt.warnings.join(' ')).toContain('failed to parse DAG run history')
    expect(await corruptStore.saveRun(makeRecord('run-1'))).toMatchObject({
      ok: false,
      code: 'dag_run_store_unreadable'
    })
    expect(await readFile(file, 'utf8')).toBe('{ not valid json')
    await writeFile(file, JSON.stringify({ not: 'array' }), 'utf8')
    expect(await createTriadDagRunStore(file).loadRuns()).toEqual({
      ok: false,
      runs: [],
      warnings: ['DAG run history file must contain a JSON array.']
    })
    const valid = makeRecord('run-valid', 'proj-a', 1005)
    await writeFile(file, JSON.stringify([valid, { bad: true }]), 'utf8')
    const partial = await createTriadDagRunStore(file).loadRuns()
    expect(partial.ok).toBe(true)
    expect(partial.runs).toEqual([valid])
    expect(partial.warnings.length).toBe(1)
    expect(partial.warnings[0]).toContain('dag_run_invalid_record')
  })

  it('serializes concurrent saves without losing writes', async () => {
    const dir = await makeTempDir('triad-dag-runs-')
    const store = createTriadDagRunStore(join(dir, 'runs.json'))
    const ids = Array.from({ length: 12 }, (_, index) => `run-${index}`)
    const results = await Promise.all(
      ids.map((id, index) => store.saveRun(makeRecord(id, undefined, 2000 + index)))
    )
    expect(results.every((result) => result.ok)).toBe(true)
    const loaded = await store.loadRuns()
    expect(loaded.ok).toBe(true)
    expect(loaded.runs.map((run) => run.runId).sort()).toEqual([...ids].sort())
    expect(await readdir(dir)).toEqual(['runs.json'])
  })

  it('deletes runs idempotently and rejects an empty run id', async () => {
    const dir = await makeTempDir('triad-dag-runs-')
    const store = createTriadDagRunStore(join(dir, 'runs.json'))
    await store.saveRun(makeRecord('run-a', undefined, 1001))
    await store.saveRun(makeRecord('run-b', undefined, 1002))
    expect(await store.deleteRun('run-a')).toEqual({
      ok: true,
      value: [makeRecord('run-b', undefined, 1002)]
    })
    expect(await store.deleteRun('missing')).toEqual({
      ok: true,
      value: [makeRecord('run-b', undefined, 1002)]
    })
    expect(await store.deleteRun('   ')).toEqual({
      ok: false,
      code: 'dag_run_invalid_run_id',
      message: 'DAG run id must not be empty.'
    })
    expect(await store.loadRuns()).toEqual({
      ok: true,
      runs: [makeRecord('run-b', undefined, 1002)],
      warnings: []
    })
  })
})
