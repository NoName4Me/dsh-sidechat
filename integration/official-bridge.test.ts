import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { OfficialDshRuntimeBridge } from '../src/host/dsh-runtime-bridge.ts'

function mockContext() {
  const guards = []
  const calls = []
  const injected = []
  const workspace = {
    id: 'workspace-test',
    path: '/workspace',
    sessionIds: ['parent-test'],
    async attachSession(id) { calls.push(['attach', id]) },
  }
  let handle
  const agent = {
    id: 'session-sidechat-test',
    model: { current: () => undefined },
    followup(message) { calls.push(['followup', message]) },
    cancel(reason) { calls.push(['cancel', reason]) },
    whenIdle: async () => {},
    inject(message) { injected.push(message) },
  }
  const context = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }) },
    agents: {
      get: () => undefined,
      async create(options) {
        calls.push(['create', options])
        options.setup({ tools: { guard(fn) { guards.push(fn) } } })
        handle = { agent, async dispose() { calls.push(['dispose']) } }
        return handle
      },
      async resume(options) {
        calls.push(['resume', options])
        options.setup({ tools: { guard(fn) { guards.push(fn) } } })
        return { agent, async dispose() { calls.push(['dispose']) } }
      },
    },
    workspaceRegistry: {
      list: () => [workspace],
      async archiveSession(id) { calls.push(['archive', id]) },
      async unarchiveSession(id) { calls.push(['unarchive', id]) },
    },
    sessionQuery: {
      async traceSession() { return { ancestors: [] } },
    },
  }
  return { context, guards, calls, injected }
}

describe('OfficialDshRuntimeBridge integration contract', () => {
  it('uses real DSH message constructors and denies tools for the side Agent', async () => {
    const f = mockContext()
    const bridge = new OfficialDshRuntimeBridge(f.context)
    const owned = await bridge.create({
      sessionId: 'session-sidechat-test', initialContext: 'Explain Cordis',
    })
    assert.equal(f.guards.length, 1)
    assert.match(f.guards[0]({ agent: { id: 'session-sidechat-test' }, name: 'bash' }), /disabled/)
    assert.match(f.guards[0]({ agent: { id: 'session-sidechat-test' }, name: 'run_code' }), /disabled/)
    assert.equal(f.guards[0]({ agent: { id: 'another-agent' }, name: 'bash' }), undefined)
    assert.equal(f.injected.length, 1)
    assert.equal(f.injected[0].source.kind, 'dsh-sidechat')
    owned.followup('Another question')
    assert.equal(f.calls.at(-1)[1].role, 'user')
    await owned.dispose()
    assert.equal(f.calls.at(-1)[0], 'dispose')
  })

  it('restores the same deny-all guard on resume', async () => {
    const f = mockContext()
    const bridge = new OfficialDshRuntimeBridge(f.context)
    await bridge.resume('session-sidechat-test')
    assert.equal(f.guards.length, 1)
    assert.match(f.guards[0]({ agent: { id: 'session-sidechat-test' }, name: 'write_file' }), /disabled/)
  })

  it('uses real typed Session IDs for archive and unarchive', async () => {
    const f = mockContext()
    const bridge = new OfficialDshRuntimeBridge(f.context)
    await bridge.archive('session-sidechat-test')
    await bridge.unarchive('session-sidechat-test')
    assert.deepEqual(f.calls.map(call => call[0]), ['archive', 'unarchive'])
  })

  it('builds a fork seed using DSH session buildForkSeed', async () => {
    const f = mockContext()
    const bridge = new OfficialDshRuntimeBridge(f.context)
    const events = [
      { seq: 0, time: 1000, type: 'turn/start', data: {} },
      { seq: 1, time: 1001, type: 'turn/end', data: { reason: { kind: 'completed' } } },
    ]
    await bridge.create({
      sessionId: 'session-sidechat-fork',
      fork: {
        parentSessionId: 'parent-test',
        eventCount: 2,
        persistedCount: 2,
        events,
      },
    })
    const createCall = f.calls.find(call => call[0] === 'create')
    assert.ok(createCall)
    const createOptions = createCall[1]
    assert.equal(createOptions.meta.isSeeded, true)
    assert.equal(createOptions.inheritedEventCount, 2)
    assert.equal(createOptions.parentSource.sessionId, 'parent-test')
    assert.equal(createOptions.parentSource.endSeq, 2)
    assert.equal(createOptions.seed.length, 3)
    assert.equal(createOptions.seed[2].type, 'session/end-seed')
    assert.equal(createOptions.seed[2].data.inherited, true)
  })

  it('attaches a promoted Session to its parent workspace before publishing it', async () => {
    const f = mockContext()
    const bridge = new OfficialDshRuntimeBridge(f.context)
    await bridge.promote('session-sidechat-test', 'parent-test')
    assert.deepEqual(f.calls.map(call => call[0]), ['attach', 'unarchive'])
  })
})
