const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ts = require('typescript')
process.env.NEXT_PUBLIC_VIDEO_GENERATION_ENABLED = 'true'
const root = path.resolve(__dirname, '../..')
const cache = new Map()
function load(file) {
  if (cache.has(file)) return cache.get(file)
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  }).outputText
  const module = { exports: {} }
  const localRequire = (name) =>
    name.startsWith('@/')
      ? load(path.join(root, 'src', `${name.slice(2)}.ts`))
      : name.startsWith('.')
        ? load(path.resolve(path.dirname(file), `${name}.ts`))
        : require(name)
  new Function('require', 'module', 'exports', compiled)(
    localRequire,
    module,
    module.exports
  )
  cache.set(file, module.exports)
  return module.exports
}
const feature = (name) => load(path.join(root, 'src/features', `${name}.ts`))
const { collectAgentAssets } = feature('agent/images')
const { parsePlanningContext } = feature('agent/plans')
const { parseVideoPlan } = feature('agent/video-plans')
const { parseAgentResponse } = feature('agent/responses')
const { buildAgentMotionCaptureWorkflow, buildAgentVideoWorkflow, getAgentTaskStatus } =
  feature('agent/workflows')
const { runAgentVideoWorkflow, runAgentWorkflow } = feature(
  'agent/video-execution'
)
const { runMotionNode, cancelMotionNode } = feature('motion-capture/workflow')
const { runVideoNodeGeneration, resumeVideoNode, videoWorkflowSignature } =
  feature('video-generation/workflow')
const { syncWorkflowReferenceAssets } = load(path.join(root, 'src/lib/workflow-reference-assets.ts'))
const { getLinkedPromptText, syncLinkedPrompt } = load(path.join(root, 'src/lib/workflow-prompts.ts'))
const model = 'minimax-h3'
const media = (kind, name) => ({
  kind,
  name: `${name}.${kind === 'image' ? 'png' : 'mp4'}`,
  mimeType: `${kind}/${kind === 'image' ? 'png' : 'mp4'}`,
  url: `https://assets.example/${name}.${kind === 'image' ? 'png' : 'mp4'}`,
  storageUrl: `https://assets.example/${name}.${kind === 'image' ? 'png' : 'mp4'}`,
  ...(kind === 'video' ? { durationSeconds: 8 } : {})
})
const assets = () =>
  collectAgentAssets(
    [],
    [],
    [
      { id: 'v', ...media('video', 'dance') },
      { id: 'i', ...media('image', 'person') }
    ]
  )
const context = () => ({
  images: [{ referenceName: 'image1', fileName: 'person.png' }],
  videos: [
    { referenceName: 'video1', fileName: 'dance.mp4', durationSeconds: 8 }
  ],
  audios: []
})
const plan = (overrides = {}) => ({
  kind: 'video',
  title: '视频复刻',
  summary: '准备深度捕捉和视频节点，提交后自动执行。',
  prompt: '复刻 @video1 的人物动作，人物为身穿白衣的女孩，背景为海边。',
  referenceNames: ['video1'],
  aspectRatio: '16:9',
  resolution: '768p',
  duration: 8,
  model,
  useDepth: true,
  sourceVideoName: 'video1',
  ...overrides
})
const build = (overrides) =>
  buildAgentVideoWorkflow(plan(overrides), assets(), [], [], 1)
const fakeFlow = (built) => {
  let nodes = structuredClone(built.nodes),
    edges = structuredClone(built.edges)
  return {
    getNodes: () => nodes,
    getEdges: () => edges,
    setNodes: (value) => {
      nodes = value
    },
    setEdges: (value) => {
      edges = value
    },
    updateNodeData: (id, data) => {
      nodes = nodes.map((node) =>
        node.id === id ? { ...node, data: { ...node.data, ...data } } : node
      )
    }
  }
}
const provider = () =>
  Response.json({
    provider: 'xcmapi',
    model,
    supported: true,
    apiKeyConfigured: true,
    modelConfigured: true,
    baseUrlConfigured: true
  })

test('linked text nodes append their visible text to image and video prompts and refresh cleanly', () => {
  const image = { id: 'image', data: { kind: 'image', title: '图像', body: '', accent: '', imageConfig: { prompt: '商业摄影' } } }
  const video = { id: 'video', data: { kind: 'video', title: '视频', body: '镜头缓慢推进', accent: '' } }
  const first = { id: 'prompt1', data: { kind: 'prompt', title: '文本1', body: '原始提示', analysis: '按材料属性分析结果执行。', accent: '' } }
  const second = { id: 'prompt2', data: { kind: 'prompt', title: '文本2', body: '补充规则', accent: '' } }
  const edges = [{ source: first.id, target: image.id }, { source: first.id, target: video.id }, { source: second.id, target: video.id }]
  assert.equal(getLinkedPromptText(image.id, [image, video, first, second], edges), '按材料属性分析结果执行。')
  assert.equal(getLinkedPromptText(video.id, [image, video, first, second], edges), '按材料属性分析结果执行。\n\n补充规则')
  assert.equal(syncLinkedPrompt(video.data.body, '', getLinkedPromptText(video.id, [image, video, first, second], edges)),
    '按材料属性分析结果执行。\n\n补充规则\n\n镜头缓慢推进')
  assert.equal(syncLinkedPrompt('按材料属性分析结果执行。\n\n补充规则\n\n镜头缓慢推进',
    '按材料属性分析结果执行。\n\n补充规则', '替换后的文字'), '替换后的文字\n\n镜头缓慢推进')
})

test('video node submission includes text connected to its prompt input', async (t) => {
  const built = build({ referenceNames: [], useDepth: false, sourceVideoName: null, prompt: '镜头缓慢推进' })
  const videoNode = built.nodes.find((node) => node.data.kind === 'video')
  const textNode = { id: 'prompt1', type: 'prompt', position: { x: 0, y: 0 },
    data: { kind: 'prompt', title: '文本1', body: '保持银灰色机身和原有布局。', accent: '' } }
  const flow = fakeFlow({ nodes: [...built.nodes, textNode], edges: [...built.edges, { source: textNode.id, target: videoNode.id }] })
  let requestBody
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url === '/api/video/config') return provider()
    assert.equal(url, '/api/video/generate')
    requestBody = options.body
    return Response.json({ task: { id: 'text-linked-task', status: 'queued' } })
  })

  await runVideoNodeGeneration(videoNode.id, flow, { waitForCompletion: false })
  assert.equal(requestBody.get('prompt'), '保持银灰色机身和原有布局。\n\n镜头缓慢推进')
  const updatedVideo = flow.getNodes().find((node) => node.id === videoNode.id)
  assert.equal(updatedVideo.data.linkedPromptSnapshot, '保持银灰色机身和原有布局。')
});

test('video catalogue preserves aliases across uploads, outputs, history and reload', () => {
  const first = assets()
  assert.deepEqual(
    first.map((asset) => asset.referenceName),
    ['video1', 'image1']
  )
  const aliases = Object.fromEntries(
    first.map((asset) => [asset.storageUrl, asset.referenceName])
  )
  const next = collectAgentAssets(
    [],
    [
      {
        role: 'user',
        text: 'old',
        attachments: [{ id: 'v', ...media('video', 'dance') }]
      }
    ],
    [{ id: 'new', ...media('video', 'new') }],
    aliases
  )
  assert.deepEqual(
    next.map((asset) => asset.referenceName),
    ['video1', 'video2']
  )
  assert.equal(next[0].durationSeconds, 8)
})

test('video contract accepts text, image and video-only replication while rejecting invalid topology and options', () => {
  assert.deepEqual(parseVideoPlan(plan(), context(), model, ['video1']), plan())
  const text = plan({
    prompt: '海边日落，镜头缓慢前移。',
    referenceNames: [],
    useDepth: false,
    sourceVideoName: null
  })
  assert.deepEqual(parseVideoPlan(text, { images: [] }, model), text)
  const image = plan({
    prompt: '让 @image1 中人物走向海边。',
    referenceNames: ['image1'],
    useDepth: false,
    sourceVideoName: null
  })
  assert.deepEqual(parseVideoPlan(image, context(), model), image)
  assert.equal(
    parsePlanningContext({ ...context(), previousPlan: plan() }, [], model)
      .previousPlan.kind,
    'video'
  )
  for (const invalid of [
    plan({ sourceVideoName: null }),
    plan({ sourceVideoName: 'image1' }),
    plan({ resolution: '4k' }),
    plan({ duration: 90 }),
    plan({ model: 'invented' }),
    plan({ prompt: '@missing', referenceNames: ['missing'] }),
    plan({ referenceNames: [] }),
    plan({ autoGenerate: true }),
    plan({
      prompt: '@image1',
      referenceNames: ['image1'],
      sourceVideoName: null
    })
  ])
    assert.equal(parseVideoPlan(invalid, context(), model), null)
  assert.equal(
    parseVideoPlan(
      plan(),
      {
        ...context(),
        videos: [{ ...context().videos[0], durationSeconds: 61 }]
      },
      model
    ),
    null
  )
  assert.equal(parseVideoPlan(image, context(), model, ['video1']), null)
  assert.equal(
    parseAgentResponse(
      { kind: 'image_workflow', message: null, plan: plan() },
      context(),
      ['gpt-image-2'],
      [],
      model
    ),
    null
  )
  assert.equal(
    parseAgentResponse(
      { kind: 'video_workflow', message: null, plan: plan() },
      context(),
      ['gpt-image-2'],
      [],
      model
    ).kind,
    'video_workflow'
  )
  assert.equal(
    parseAgentResponse(
      { kind: 'video_workflow', message: null, plan: plan() },
      context(),
      [],
      [],
      ''
    ),
    null
  )
})

test('building video workflows never executes: text has one node, image connects directly, replication inserts depth', (t) => {
  const request = t.mock.method(global, 'fetch', async () => {
    throw new Error('unexpected request')
  })
  const text = build({
    prompt: '日落',
    referenceNames: [],
    useDepth: false,
    sourceVideoName: null
  })
  assert.deepEqual(
    text.nodes.map((node) => node.data.kind),
    ['video']
  )
  assert.equal(text.edges.length, 0)
  const image = build({
    prompt: '让 @image1 中人物走动',
    referenceNames: ['image1'],
    useDepth: false,
    sourceVideoName: null
  })
  assert.deepEqual(
    image.nodes.map((node) => node.data.kind),
    ['material', 'video']
  )
  assert.equal(image.edges[0].target, image.task.videoNodeId)
  const replication = build()
  assert.deepEqual(
    replication.nodes.map((node) => node.data.kind),
    ['material', 'motion', 'video']
  )
  assert.ok(
    replication.edges.some(
      (edge) =>
        edge.source === replication.task.motionNodeId &&
        edge.target === replication.task.videoNodeId
    )
  )
  assert.equal(
    replication.nodes.at(-1).data.body,
    '复刻 @深度视频 的人物动作，人物为身穿白衣的女孩，背景为海边。'
  )
  assert.equal(replication.nodes.at(-1).data.videoGenerationStatus, undefined)
  const mixed = build({
    prompt: '@video1 动作，@image1 人物',
    referenceNames: ['video1', 'image1']
  })
  const character = mixed.nodes.find(
    (node) => node.data.referenceName === 'image1'
  )
  assert.ok(
    mixed.edges.some(
      (edge) =>
        edge.source === character.id && edge.target === mixed.task.videoNodeId
    )
  )
  const cancelled = { ...replication.task, status: 'cancelled' }
  assert.equal(
    getAgentTaskStatus(cancelled, replication.nodes, replication.edges),
    'cancelled'
  )
  assert.equal(request.mock.callCount(), 0)
})

test('workflow signatures check sources, settings and topology, tolerate movement and generated depth, and preserve previous versions', () => {
  const built = build()
  const expected = built.task.signature
  built.nodes[0].position.x += 30
  built.nodes[0].data.media.durationSeconds = 8.01
  built.nodes.find((node) => node.id === built.task.motionNodeId).data.media =
    media('video', 'depth')
  assert.equal(
    videoWorkflowSignature(built.task.videoNodeId, built.nodes, built.edges),
    expected
  )
  const previous = structuredClone(built)
  const next = buildAgentVideoWorkflow(
    plan(),
    assets(),
    built.nodes,
    built.edges,
    2
  )
  assert.deepEqual(built, previous)
  assert.equal(next.task.version, 2)
  for (const mutate of [
    (nodes) => {
      nodes.at(-1).data.body += ' changed'
    },
    (nodes) => {
      nodes[0].data.media.url = 'blob:new'
      delete nodes[0].data.media.storageUrl
    },
    (nodes) => {
      nodes.find(
        (node) => node.data.kind === 'motion'
      ).data.motionCaptureConfig.quality = 'high'
    },
    (_nodes, edges) => edges.pop()
  ]) {
    const nodes = structuredClone(built.nodes),
      edges = structuredClone(built.edges)
    mutate(nodes, edges)
    assert.equal(getAgentTaskStatus(built.task, nodes, edges), 'stale')
  }
})

test('linked reference asset synchronization does not invalidate a newly built video workflow', async () => {
  const built = build({
    prompt: '@image1 制作耳机广告',
    referenceNames: ['image1'],
    useDepth: false,
    sourceVideoName: null
  })
  const syncedNodes = syncWorkflowReferenceAssets(built.nodes, built.edges)

  assert.notEqual(syncedNodes, built.nodes)
  assert.equal(
    videoWorkflowSignature(built.task.videoNodeId, syncedNodes, built.edges),
    built.task.signature
  )

  const withManualReference = structuredClone(syncedNodes)
  withManualReference.at(-1).data.referenceAssets = [{
    id: 'manual-image',
    referenceName: 'manual-image',
    media: media('image', 'manual-image')
  }]
  assert.notEqual(
    videoWorkflowSignature(built.task.videoNodeId, withManualReference, built.edges),
    built.task.signature
  )

  const flow = fakeFlow({ nodes: syncedNodes, edges: built.edges })
  let generationSubmitted = false
  await runAgentVideoWorkflow(built.task, flow, {
    signal: new AbortController().signal,
    flush: async () => true,
    video: async (_id, _flow, options) => {
      await options.beforeSubmit()
      generationSubmitted = true
      return { outputs: [{ nodeId: built.task.videoNodeId, title: '广告视频', media: media('video', 'output') }] }
    }
  })
  assert.equal(generationSubmitted, true)
});

test('automatic Agent execution runs depth before video; depth failures, stale settings and save failures stop submission', async () => {
  const built = build()
  const flow = fakeFlow(built)
  const calls = []
  await runAgentVideoWorkflow(built.task, flow, {
    signal: new AbortController().signal,
    flush: async () => true,
    motion: async (id) => {
      calls.push(['depth', id])
    },
    video: async (id, _flow, options) => {
      await options.beforeSubmit()
      calls.push(['video', id])
    }
  })
  assert.deepEqual(
    calls.map(([kind]) => kind),
    ['depth', 'video']
  )
  let submitted = 0
  await assert.rejects(
    runAgentVideoWorkflow(built.task, flow, {
      signal: new AbortController().signal,
      flush: async () => true,
      motion: async () => {
        throw new Error('GPU failed')
      },
      video: async () => {
        submitted++
      }
    }),
    /GPU failed/
  )
  await assert.rejects(
    runAgentVideoWorkflow(built.task, flow, {
      signal: new AbortController().signal,
      flush: async () => false,
      motion: async () => {
        throw new Error('must not start')
      },
      video: async () => {
        submitted++
      }
    }),
    /尚未保存/
  )
  await assert.rejects(
    runAgentVideoWorkflow(built.task, flow, {
      signal: new AbortController().signal,
      flush: async () => true,
      motion: async () => {
        flow.updateNodeData(built.task.videoNodeId, {
          body: 'edited during depth'
        })
      },
      video: async () => {
        submitted++
      }
    }),
    /已变化/
  )
  assert.equal(submitted, 0)
})

test('Agent automatically submits a text-to-video workflow and records its result', async (t) => {
  const built = build({
    prompt: '海边日落，镜头缓慢前移。',
    referenceNames: [],
    useDepth: false,
    sourceVideoName: null
  })
  const flow = fakeFlow(built)
  const calls = []
  t.mock.method(global, 'fetch', async (url, options) => {
    calls.push(url)
    if (url === '/api/video/config') return provider()
    if (url === '/api/video/generate')
      return Response.json({ task: { id: 'automatic-task', status: 'queued' } })
    assert.equal(url, '/api/video/tasks/automatic-task')
    return Response.json({
      task: {
        id: 'automatic-task',
        status: 'succeeded',
        videoUrl: 'https://assets.example/automatic.mp4'
      }
    })
  })

  await runAgentWorkflow(built.task, flow, {
    signal: new AbortController().signal,
    flush: async () => true
  })

  assert.deepEqual(calls, [
    '/api/video/config',
    '/api/video/generate',
    '/api/video/tasks/automatic-task'
  ])
  assert.equal(flow.getNodes().at(-1).data.videoGenerationStatus, 'succeeded')
  assert.equal(
    getAgentTaskStatus(built.task, flow.getNodes(), flow.getEdges()),
    'succeeded'
  )
})

test('shared motion runner updates node progress and exposes only a successful unchanged source', async () => {
  const built = build(),
    flow = fakeFlow(built)
  const result = media('video', 'depth')
  await runMotionNode(built.task.motionNodeId, flow, {
    signal: new AbortController().signal,
    capture: async ({ onProgress }) => {
      onProgress(65, '深度处理中')
      return result
    }
  })
  const node = flow
    .getNodes()
    .find((node) => node.id === built.task.motionNodeId)
  assert.equal(node.data.motionCaptureStatus, 'succeeded')
  assert.equal(node.data.motionCaptureProgress, 100)
  assert.equal(node.data.media.storageUrl, result.storageUrl)
  const changed = fakeFlow(built)
  await assert.rejects(
    runMotionNode(built.task.motionNodeId, changed, {
      signal: new AbortController().signal,
      capture: async () => {
        changed.setEdges([])
        return result
      }
    }),
    /已变化/
  )
  assert.equal(
    changed.getNodes().find((node) => node.id === built.task.motionNodeId).data
      .motionCaptureStatus,
    'failed'
  )
})

test('the shared depth runner processes a directly uploaded video without a source edge', async () => {
  const [asset] = collectAgentAssets([], [], [{ id: 'upload', ...media('video', 'uploaded-dance') }]);
  const built = buildAgentMotionCaptureWorkflow({ kind: 'motion-capture', title: '舞蹈深度图',
    summary: '使用默认深度参数。', sourceVideoName: asset.referenceName, quality: 'medium', contrast: 1, invert: false }, [asset], [], [], 1)
  const flow = fakeFlow(built)
  const output = media('video', 'depth-output')
  let captured
  await runMotionNode(built.task.motionNodeId, flow, {
    signal: new AbortController().signal,
    capture: async ({ media: input }) => { captured = input; return output },
  })
  const node = flow.getNodes().find(({ id }) => id === built.task.motionNodeId)
  assert.deepEqual(flow.getEdges(), [])
  assert.deepEqual(captured, asset.media)
  assert.equal(node.data.motionCaptureStatus, 'succeeded')
  assert.deepEqual(node.data.media, output)
})

test('video runner submits once after its pre-submit guard, keeps output duration separate from depth duration and polls with the panel closed', async (t) => {
  const built = build({ duration: 10 }),
    flow = fakeFlow(built)
  flow.updateNodeData(built.task.motionNodeId, {
    media: media('video', 'depth'),
    motionCaptureStatus: 'succeeded'
  })
  let allow, atGate
  const gate = new Promise((resolve) => {
    allow = resolve
  })
  const reached = new Promise((resolve) => {
    atGate = resolve
  })
  const paid = [],
    queries = []
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url === '/api/video/config') return provider()
    if (url === '/api/video/generate') {
      paid.push(options.body)
      return Response.json({ task: { id: 'task-1', status: 'queued' } })
    }
    queries.push(url)
    return Response.json({
      task: {
        id: 'task-1',
        status: 'succeeded',
        videoUrl: 'https://assets.example/output.mp4'
      }
    })
  })
  const running = runVideoNodeGeneration(built.task.videoNodeId, flow, {
    beforeSubmit: () => {
      atGate()
      return gate
    }
  })
  await reached
  assert.equal(paid.length, 0)
  await assert.rejects(
    runVideoNodeGeneration(built.task.videoNodeId, flow),
    /重复提交/
  )
  allow()
  await running
  assert.equal(paid.length, 1)
  assert.equal(
    paid[0].get('duration'),
    '10',
    'the selected output duration is not replaced by the 8-second depth reference'
  )
  const manifest = JSON.parse(paid[0].get('referenceManifest'))
  assert.equal(manifest[0].referenceName, '深度视频')
  assert.equal(manifest[0].durationSeconds, 8)
  assert.equal(manifest[0].url, media('video', 'depth').storageUrl)
  assert.deepEqual(queries, ['/api/video/tasks/task-1'])
  assert.equal(
    getAgentTaskStatus(built.task, flow.getNodes(), flow.getEdges()),
    'succeeded'
  )
})

test('stopping an Agent while video submission is in flight keeps the receipt for settlement', { timeout: 5000 }, async (t) => {
  const built = build({ referenceNames: [], useDepth: false, sourceVideoName: null, prompt: '生成一段城市夜景' })
  const flow = fakeFlow(built)
  const id = built.task.videoNodeId
  const controller = new AbortController()
  let releaseSubmission, submitted
  const receipt = new Promise((resolve) => { releaseSubmission = resolve })
  const reached = new Promise((resolve) => { submitted = resolve })
  const urls = []
  t.mock.method(global, 'fetch', async (url) => {
    urls.push(url)
    if (url === '/api/video/config') return provider()
    if (url === '/api/video/generate') {
      submitted()
      return receipt
    }
    assert.equal(url, '/api/video/tasks/task-stopped')
    return Response.json({ task: { id: 'task-stopped', status: 'succeeded',
      videoUrl: 'https://assets.example/output.mp4', pointsSpent: 20 } })
  })
  const running = runAgentVideoWorkflow(built.task, flow, {
    signal: controller.signal, flush: async () => true, wasStopped: () => controller.signal.aborted
  })
  const readNode = () => flow.getNodes().find((node) => node.id === id).data
  const stopped = assert.rejects(running, { name: 'AbortError' })
  await reached
  controller.abort()
  assert.equal(readNode().videoGenerationStatus, 'cancelled')
  releaseSubmission(Response.json({ task: { id: 'task-stopped', status: 'queued' } }))
  await stopped
  assert.equal(readNode().videoTaskId, 'task-stopped')
  assert.deepEqual(urls, ['/api/video/config', '/api/video/generate'])
  await resumeVideoNode(id, flow, new AbortController().signal)
  assert.equal(readNode().videoGenerationStatus, 'cancelled')
  assert.equal(readNode().videoTaskId, undefined)
  assert.equal(readNode().videoPointsSpent, 20)
  assert.equal(readNode().media, undefined)
  assert.deepEqual(urls, ['/api/video/config', '/api/video/generate', '/api/video/tasks/task-stopped'])
})

test('video submission failure is not retried and changed settings never reach the paid endpoint', async (t) => {
  const text = () =>
    build({
      prompt: '日落',
      referenceNames: [],
      useDepth: false,
      sourceVideoName: null
    })
  let paid = 0
  t.mock.method(global, 'fetch', async (url) => {
    if (url === '/api/video/config') return provider()
    paid++
    throw new Error('connection lost')
  })
  const built = text(),
    flow = fakeFlow(built)
  await assert.rejects(
    runVideoNodeGeneration(built.task.videoNodeId, flow, {
      beforeSubmit: async () => {
        flow.updateNodeData(built.task.videoNodeId, { body: 'changed' })
      }
    }),
    /已变化/
  )
  assert.equal(paid, 0)
  const next = text(),
    nextFlow = fakeFlow(next)
  await assert.rejects(
    runVideoNodeGeneration(next.task.videoNodeId, nextFlow),
    /connection lost/
  )
  assert.equal(paid, 1)
  assert.equal(nextFlow.getNodes().at(-1).data.videoGenerationStatus, 'failed')
})

test('maintenance blocks manual and Agent video submissions and writes the node error before any video or depth request', async (t) => {
  const previous = process.env.NEXT_PUBLIC_VIDEO_GENERATION_ENABLED
  t.after(() => {
    process.env.NEXT_PUBLIC_VIDEO_GENERATION_ENABLED = previous ?? 'true'
  })
  process.env.NEXT_PUBLIC_VIDEO_GENERATION_ENABLED = 'false'
  let requests = 0
  t.mock.method(global, 'fetch', async () => {
    requests += 1
    throw new Error('Video requests must remain blocked during maintenance.')
  })

  const manual = build({
    prompt: '日落',
    referenceNames: [],
    useDepth: false,
    sourceVideoName: null
  })
  const manualFlow = fakeFlow(manual)
  await assert.rejects(runVideoNodeGeneration(manual.task.videoNodeId, manualFlow), /中转维护暂时停用视频生成（该环境没用官方贵）/)
  const manualNode = manualFlow.getNodes().find((node) => node.id === manual.task.videoNodeId)
  assert.equal(manualNode.data.videoGenerationStatus, 'failed')
  assert.equal(manualNode.data.videoError, '中转维护暂时停用视频生成（该环境没用官方贵）')

  const agent = build()
  const agentFlow = fakeFlow(agent)
  let depthRuns = 0
  await assert.rejects(runAgentVideoWorkflow(agent.task, agentFlow, {
    signal: new AbortController().signal,
    flush: async () => true,
    motion: async () => { depthRuns += 1; throw new Error('Depth processing must not start.') },
  }), /中转维护暂时停用视频生成（该环境没用官方贵）/)
  const agentNode = agentFlow.getNodes().find((node) => node.id === agent.task.videoNodeId)
  assert.equal(agentNode.data.videoGenerationStatus, 'failed')
  assert.equal(agentNode.data.videoError, '中转维护暂时停用视频生成（该环境没用官方贵）')
  assert.equal(depthRuns, 0)
  assert.equal(requests, 0)
})

test('reload resumes an existing video task with GET only and never creates another task', async (t) => {
  const built = build({
      prompt: '日落',
      referenceNames: [],
      useDepth: false,
      sourceVideoName: null
    }),
    flow = fakeFlow(built)
  flow.updateNodeData(built.task.videoNodeId, {
    videoTaskId: 'saved-task',
    videoGenerationStatus: 'generating'
  })
  const calls = []
  t.mock.method(global, 'fetch', async (url) => {
    calls.push(url)
    return Response.json({
      task: {
        id: 'saved-task',
        status: 'succeeded',
        videoUrl: 'https://assets.example/saved.mp4'
      }
    })
  })
  await resumeVideoNode(
    built.task.videoNodeId,
    flow,
    new AbortController().signal
  )
  assert.deepEqual(calls, ['/api/video/tasks/saved-task'])
  assert.equal(
    flow.getNodes().at(-1).data.media.url,
    'https://assets.example/saved.mp4'
  )
})

test('cancelling depth from its node also stops an Agent workflow before video submission', async () => {
  const built = build(),
    flow = fakeFlow(built)
  let started
  const ready = new Promise((resolve) => {
    started = resolve
  })
  let paid = 0
  const running = runAgentVideoWorkflow(built.task, flow, {
    signal: new AbortController().signal,
    flush: async () => true,
    motion: (id, currentFlow, options) =>
      runMotionNode(id, currentFlow, {
        ...options,
        capture: async ({ signal }) => {
          started()
          return new Promise((_resolve, reject) =>
            signal.addEventListener(
              'abort',
              () => reject(new Error('cancelled')),
              { once: true }
            )
          )
        }
      }),
    video: async () => {
      paid++
    }
  })
  await ready
  cancelMotionNode(built.task.motionNodeId)
  await assert.rejects(running, /cancelled/)
  assert.equal(paid, 0)
  assert.equal(
    flow.getNodes().find((node) => node.id === built.task.motionNodeId).data
      .motionCaptureError,
    '已取消处理，可以重新开始。'
  )
})
