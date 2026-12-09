const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');
function createLoader(dependencies = {}) {
  const cache = new Map();
  return function load(file) {
    if (cache.has(file)) return cache.get(file);
    const compiled = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} };
    const localRequire = (name) => name.startsWith('@/') ? load(path.join(root, 'src', `${name.slice(2)}.ts`))
      : name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : dependencies[name] ?? require(name);
    new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
    cache.set(file, module.exports);
    return module.exports;
  };
}

function configureModel(t, provider = 'openai', strict = 'true', baseUrl = 'https://fixture.invalid/v1') {
  const settings = { CHAT_MODEL: 'fixture-planner', CHAT_MODEL_PROVIDER: provider, CHAT_MODEL_API_KEY: 'fixture-only-key', CHAT_MODEL_BASE_URL: baseUrl, CHAT_MODEL_STRICT_TOOLS: strict };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
}

function modelToolResponse(name, args) {
  const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture-skill-route', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'route-call', type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
    + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}

function skillRouteResponse(body, skillId = 'general') {
  if (body.tool_choice?.function?.name !== 'select_agent_skill') return null;
  return modelToolResponse('select_agent_skill', { skillId, toolIds: [], confidence: 1, reason: '测试路由结果' });
}

const generalSkillRouteResponse = (body) => skillRouteResponse(body);

test('selected Ark chat models use the Responses API for routing, planning, and results', async (t) => {
  configureModel(t, 'openai', 'false', 'https://api.deepseek.com');
  process.env.CHAT_MODEL = 'deepseek-v4-pro';
  const previous = { ARK_API_KEY: process.env.ARK_API_KEY, ARK_BASE_URL: process.env.ARK_BASE_URL };
  Object.assign(process.env, { ARK_API_KEY: 'fixture-ark-key', ARK_BASE_URL: 'https://ark.fixture.invalid/api/v3' });
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const load = createLoader();
  const { getAgentChatModels, resolveAgentChatModel } = load(path.join(root, 'src/lib/agent-models.ts'));
  const { POST: chat } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const { POST: summarize } = load(path.join(root, 'src/app/api/agent/results/route.ts'));
  assert.deepEqual(getAgentChatModels().map(({ label }) => label), [
    'doubao-seed-evolving', '（官）deepseek-v4-pro', '（Dou）deepseek-v4-pro', 'doubao-seed-2-1-lite',
  ]);
  const responses = {
    select_agent_skill: { skillId: 'general', toolIds: [], confidence: 1, reason: '普通对话' },
    submit_agent_response: { kind: 'reply', message: '你好。' },
    submit_generation_summary: { text: '已生成 1 张图片。', table: null },
  };
  const calls = [];
  let incomplete = false;
  t.mock.method(global, 'fetch', async (input, options) => {
    const request = new Request(input, options);
    assert.equal(request.url, 'https://ark.fixture.invalid/api/v3/responses');
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-ark-key');
    const { model, input: messages, tools, tool_choice: choice, stream, store } = await request.json();
    assert.ok(messages.every(({ content }) => typeof content === 'string'));
    assert.equal(messages[0].role, 'system');
    assert.deepEqual(choice, { type: 'function', name: tools[0].name });
    assert.ok(tools[0].parameters && tools[0].strict === false && !tools[0].function);
    assert.equal(stream, false);
    assert.equal(store, false);
    calls.push([model, choice.name]);
    return Response.json({
      status: incomplete && choice.name === 'submit_agent_response' ? 'incomplete' : 'completed',
      output: [{ type: 'function_call', call_id: 'fixture-call', name: choice.name, arguments: JSON.stringify(responses[choice.name]) }],
    });
  });
  const chatRequest = (chatModel) => new Request('http://localhost/api/agent/chat', {
    method: 'POST', body: JSON.stringify({ chatModel, messages: [{ role: 'user', content: '你好' }] }),
  });
  const resultRequest = (chatModel) => new Request('http://localhost/api/agent/results', {
    method: 'POST', body: JSON.stringify({ chatModel, jobs: [{ title: '草地', direction: '水彩', kind: 'image', outputs: [{ title: '草地' }] }] }),
  });
  for (const [id, model] of [[undefined, 'doubao-seed-evolving'], ['ark-deepseek-v4-pro', 'deepseek-v4-pro-ga-260813'],
    ['doubao-seed-2-1-lite', 'doubao-seed-2-1-lite-260915'], ['doubao-seed-evolving', 'doubao-seed-evolving']]) {
    const result = await chat(chatRequest(id));
    assert.match(await result.text(), /"type":"token","token":"你好。"/u);
    const summary = await summarize(resultRequest(id));
    assert.deepEqual(await summary.json(), { summary: { text: '已生成 1 张图片。' } });
    assert.deepEqual(calls.slice(-3), Object.keys(responses).map((name) => [model, name]));
  }
  const plan = { title: '草地', summary: '生成水彩草地插画。', prompt: '阳光下的草地，水彩插画。',
    referenceNames: [], aspectRatio: '4:3', size: '2K', model: 'doubao-seedream-4-0-20260415', count: 1 };
  responses.submit_agent_response = { kind: 'image_workflow', plan };
  assert.match(await (await chat(chatRequest('doubao-seed-2-1-lite'))).text(), /"type":"workflow"/u);
  responses.submit_agent_response = { kind: 'image_workflow', plan: { ...plan, referenceNames: ['unknown'] } };
  const invalid = await (await chat(chatRequest('doubao-seed-2-1-lite'))).text();
  assert.match(invalid, /"type":"error"/u);
  assert.doesNotMatch(invalid, /"type":"workflow"/u);
  incomplete = true;
  const failed = await (await chat(chatRequest('doubao-seed-evolving'))).text();
  assert.match(failed, /"type":"error"/u);
  assert.doesNotMatch(failed, /"type":"(?:token|workflow|done)"/u);
  const before = calls.length;
  assert.equal((await chat(chatRequest('unknown-model'))).status, 400);
  delete process.env.ARK_API_KEY;
  assert.equal(resolveAgentChatModel(undefined), 'configured');
  assert.equal((await summarize(resultRequest('doubao-seed-evolving'))).status, 400);
  assert.equal(calls.length, before);
});

test('result summaries use one text model request and keep the skill’s table rules', async (t) => {
  configureModel(t);
  const load = createLoader();
  const vision = load(path.join(root, 'src/lib/doubao-vision.ts'));
  const storage = load(path.join(root, 'src/lib/tos-storage.ts'));
  const url = 'https://storage.fixture.invalid/images/product.png';
  const output = { title: '商品图' };
  const job = { title: '商品图', direction: '侧光突出边框', kind: 'image', expected: 1, outputs: [output] };
  const table = { headers: ['序号', '素材', '效果'], rows: [['1', '商品图', '已生成。设计方向为侧光突出边框。']] };
  t.mock.method(storage, 'isTosPublicObjectUrl', () => true);
  const review = t.mock.method(vision, 'analyzeWithDoubaoVision', async () => '画面可见侧光');
  const summarize = t.mock.method(global, 'fetch', async (input, options) => {
    const request = new Request(input, options);
    assert.equal(request.url, 'https://fixture.invalid/v1/chat/completions');
    const body = await request.json();
    const name = body.tool_choice.function.name;
    assert.equal(name, 'submit_generation_summary');
    assert.match(body.messages[0].content, /约 100–200 字/);
    assert.deepEqual(JSON.parse(body.messages[1].content), { jobs: [job], revision: false });
    const args = { text: '已生成 1 张图片。', table: body.messages[0].content.includes('序号 / 素材 / 效果') ? table : null };
    const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture-summary', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'summary-call', type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
      + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const { POST } = load(path.join(root, 'src/app/api/agent/results/route.ts'));
  for (const [skillId, expectedTable] of [['ecommerce-image-set', table], ['creative-design', undefined]]) {
    const calls = summarize.mock.callCount();
    const response = await POST(new Request('http://localhost/api/agent/results', {
      method: 'POST', body: JSON.stringify({ jobs: [{ ...job, outputs: [{ ...output, url }] }], skillId }),
    }));
    assert.equal(response.status, 200);
    const { summary } = await response.json();
    assert.equal(summary.text, '已生成 1 张图片。');
    assert.deepEqual(summary.table, expectedTable);
    assert.equal(summarize.mock.callCount(), calls + 1);
    assert.equal(review.mock.callCount(), 0);
  }
});

test('a stopped turn stays visible but cannot supply references or a pending proposal to the next request', async (t) => {
  const refs = [];
  let hookIndex = 0;
  const load = createLoader({ react: {
    useRef(initial) { return refs[hookIndex++] ?? (refs[hookIndex - 1] = { current: initial }); },
    useState(initial) { return [initial, () => {}]; },
    useEffect() {},
  } });
  const { useAgentController } = load(path.join(root, 'src/features/agent/use-agent-controller.ts'));
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const agent = load(path.join(root, 'src/lib/agent.ts'));
  const skillId = 'ecommerce-image-set';
  const skillName = '电商素材设计';
  const generation = { kind: 'image', model: 'gpt-image-2', aspectRatio: '1:1', size: '2K' };
  const images = ['image1', 'image2'].map((referenceName) => {
    const fileName = `${referenceName}.png`;
    const url = `https://storage.fixture.invalid/${fileName}`;
    return { referenceName, fileName, url, mimeType: 'image/png', media: { url }, mediaKind: 'image', canReference: true };
  });
  const currentUserText = '@image2 根据这耳机产品生成淘宝套图';
  const plan = {
    title: '新耳机套图', summary: '耳机电商展示', globalStyle: '自然光',
    productInfo: [{ label: '商品名称', values: ['头戴式耳机'] }],
    items: [{ slot: '白底图', direction: '展示外观', title: '白底图', prompt: '以 @image2 为商品参考',
      referenceNames: ['image2'], model: generation.model, aspectRatio: generation.aspectRatio, size: generation.size }],
  };
  t.mock.method(load(path.join(root, 'src/lib/tos-storage.ts')), 'isTosPublicObjectUrl', () => true);
  t.mock.method(agent, 'routeAgentSkill', async (_text, _canvas, skills) => ({ skill: skills.find(({ id }) => id === skillId), tools: [] }));
  t.mock.method(agent, 'getAgentGraph', async () => ({ async *stream({ messages }) {
    assert.match(messages[0].content, /本轮必须使用的素材为 \["@image2"\]/);
    assert.deepEqual(messages.slice(1).map(({ content }) => content), ['后续都用清爽风格', '好的', currentUserText]);
    yield { assistant: { messages: [{ tool_calls: [{ name: 'submit_agent_response',
      args: { kind: 'image_set_proposal', message: null, plan } }], content: '', response_metadata: { finish_reason: 'tool_calls' } }] } };
  } }));
  let resolveFirstToken;
  const receivedFirstToken = new Promise((resolve) => { resolveFirstToken = resolve; });
  let messages = [{ role: 'user', text: '后续都用清爽风格' }, { role: 'assistant', text: '好的' }];
  const render = (prompt) => {
    hookIndex = 0;
    return useAgentController({ sessionId: 'earphones', prompt, messages, images, generation, generationReady: true,
      attachments: [], isUploading: false, flow: { getNodes: () => [], getEdges: () => [] },
      setPrompt() {}, clearAttachments() {},
      setMessages(update) {
        messages = update(messages);
        if (messages.at(-1)?.text === '尚未完成的方案') resolveFirstToken();
      },
    });
  };
  let requestCount = 0;
  t.mock.method(global, 'fetch', async (_url, { body, signal }) => {
    if (++requestCount === 1) {
      return new Response(new ReadableStream({
        start(controller) {
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
          for (const event of [{ type: 'skill', id: skillId, name: skillName, stage: 'planning' },
            { type: 'token', token: '尚未完成的方案' }, { type: 'proposal', proposal: { id: 'uncommitted', status: 'awaiting_confirmation' } }]) {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
          }
        },
      }));
    }
    assert.equal(JSON.parse(body).canvas.pendingProposal, undefined);
    return POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body, signal }));
  });
  const oldRun = render('@image1 根据这耳机产品生成淘宝套图');
  const stopped = oldRun.send();
  await receivedFirstToken;
  oldRun.stop('earphones');
  await render(currentUserText).send();
  await stopped;
  assert.equal(messages[2].text, '@image1 根据这耳机产品生成淘宝套图');
  assert.equal(messages[3].skillCallout.status, 'cancelled');
  assert.equal(messages[3].imageSetProposal, undefined);
  assert.deepEqual(messages.at(-1).imageSetProposal.items[0].plan.referenceNames, ['image2']);
  assert.deepEqual(messages.at(-1).imageSetProposal.productReferenceKeys, [images[1].url]);
  assert.equal(messages.at(-1).skillCallout.status, 'complete');
});

test('the Agent can send a general canvas-tool request while generation settings are unavailable', async (t) => {
  const load = createLoader({ react: {
    useRef(initial) { return { current: initial }; },
    useState(initial) { return [initial, () => {}]; },
    useEffect() {},
  } });
  const { useAgentController } = load(path.join(root, 'src/features/agent/use-agent-controller.ts'));
  let requestBody;
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, '/api/agent/chat');
    requestBody = JSON.parse(options.body);
    return new Response([
      { type: 'token', token: '你想按几行几列裁切？' },
      { type: 'done' },
    ].map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(''));
  });

  let messages = [];
  const agent = useAgentController({
    sessionId: 'canvas-tools', prompt: '帮我把这张图做宫格裁剪', messages, images: [], attachments: [],
    isUploading: false, generationReady: false, chatModel: 'doubao-seed-evolving',
    generation: { kind: 'image', model: '', aspectRatio: '16:9', size: '2K', modelMode: 'auto', aspectRatioMode: 'auto', sizeMode: 'auto' },
    flow: { getNodes: () => [], getEdges: () => [] },
    setMessages(update) { messages = update(messages); }, setPrompt() {}, clearAttachments() {},
    saveHistory() {}, onBeforeBuild() {}, flush: async () => true, focusNodes() {},
  });

  await agent.send();
  assert.equal(requestBody.chatModel, 'doubao-seed-evolving');
  assert.equal(requestBody.generationReady, false);
  assert.equal(Object.hasOwn(requestBody, 'generation'), false);
  assert.equal(messages.at(-1).text, '你想按几行几列裁切？');
});

test('real LangChain schema output supports workflows, chat and clarification; invalid output never reaches the canvas', async (t) => {
  const plan = { title: '小狗合成', summary: '我会连接两张素材并设置 2K 方形图片，提交后自动生成。', prompt: '以 @image1 为背景，@image2 小狗坐在中央仰望天空。', referenceNames: ['image1', 'image2'], aspectRatio: '1:1', size: '2K', model: 'gpt-image-2', count: 1 };
  const envelope = { kind: 'image_workflow', message: null, plan };
  const images = [{ referenceName: 'image1', fileName: 'background.png' }, { referenceName: 'image2', fileName: 'dog.png' }];
  const calls = [];
  let reply = { args: envelope };
  configureModel(t);
  t.mock.method(console, 'error', () => {});
  t.mock.method(global, 'fetch', async (input, options) => {
    const url = input instanceof Request ? input.url : String(input);
    assert.equal(url, 'https://fixture.invalid/v1/chat/completions');
    const body = JSON.parse(options?.body ?? await input.text());
    const routeResponse = generalSkillRouteResponse(body);
    if (routeResponse) return routeResponse;
    calls.push({ url, body });
    const events = [];
    const event = (delta, reason = null) => events.push(`data: ${JSON.stringify({ id: 'fixture-chat', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`);
    if (reply.textOnly) {
      event({ role: 'assistant', content: reply.textOnly });
      event({}, 'stop');
      return new Response(events.join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    }
    event({ role: 'assistant', content: reply.text ?? null, tool_calls: [{ index: 0, id: 'fixture-call', type: 'function', function: { name: reply.toolName ?? 'submit_agent_response', arguments: '' } }] });
    const args = reply.rawArgs ?? JSON.stringify(reply.args);
    event({ tool_calls: [{ index: 0, function: { arguments: args.slice(0, 80) } }] });
    event({ tool_calls: [{ index: 0, function: { arguments: args.slice(80) } }] });
    if (reply.multiple) event({ tool_calls: [{ index: 1, id: 'fixture-extra', type: 'function', function: { name: 'submit_agent_response', arguments: args } }] });
    if (!reply.unfinished) event({}, reply.finishReason ?? 'tool_calls');
    return new Response(events.join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const load = createLoader();
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const post = async (content = plan.prompt, catalogue = images) => {
    const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content }], canvas: { images: catalogue } }) }));
    assert.equal(response.status, 200);
    return (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  };
  const frames = await post();
  assert.deepEqual(frames.map((event) => event.type), ['token', 'workflow', 'done']);
  assert.deepEqual(frames[1].plan, plan);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://fixture.invalid/v1/chat/completions');
  assert.equal(calls[0].body.tools.length, 1);
  const tool = calls[0].body.tools[0].function;
  assert.equal(tool.name, 'submit_agent_response');
  assert.equal(tool.strict, true);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.deepEqual(tool.parameters.required, ['kind', 'message', 'plan']);
  const planSchema = tool.parameters.properties.plan.anyOf[0];
  assert.equal(planSchema.additionalProperties, false);
  assert.deepEqual(planSchema.properties.model.enum, ['gpt-image-2']);
  assert.deepEqual(planSchema.properties.referenceNames.items.enum, ['image1', 'image2']);
  assert.deepEqual(calls[0].body.tool_choice, { type: 'function', function: { name: tool.name } });
  assert.equal(calls[0].body.parallel_tool_calls, false);
  assert.equal(calls[0].body.thinking, undefined, 'other providers do not receive DeepSeek-specific options');
  assert.ok(calls[0].body.messages.every((message) => typeof message.content === 'string'));
  assert.equal(planSchema.properties.count.type, 'integer');
  assert.equal(planSchema.properties.count.maximum, 10);
  assert.ok(planSchema.required.includes('count'));

  const threePrompt = '生成3张 尺寸9:16 质量2k的图片： @image3 根据这个场景，不要改变场景色调、实物、风格，将@image1 这只边牧放入场景，近大远小原则，站在小路左边 回头吐舌头看着我，要有真实场景的质感';
  const threePlan = { ...plan, prompt: threePrompt, referenceNames: ['image3', 'image1'], aspectRatio: '9:16', count: 3 };
  reply = { args: { kind: 'image_workflow', message: null, plan: threePlan } };
  const threeFrames = await post(threePrompt, [{ referenceName: 'image3', fileName: 'scene.png' }, { referenceName: 'image1', fileName: 'dog.png' }]);
  assert.deepEqual(threeFrames.map((frame) => frame.type), ['token', 'workflow', 'done']);
  assert.deepEqual(threeFrames[1].plan, threePlan);

  for (const kind of ['reply', 'clarification']) {
    reply = { args: { kind, message: '可以先描述你想生成的画面。', plan: null } };
    const chatFrames = await post('你好', []);
    assert.deepEqual(chatFrames, [{ type: 'token', token: reply.args.message }, { type: 'done' }]);
  }
  // Reusing the model must not retain another canvas's image catalogue.
  await post('你好', [{ referenceName: '新图', fileName: 'new.png' }]);
  assert.deepEqual(calls.at(-1).body.tools[0].function.parameters.properties.plan.anyOf[0].properties.referenceNames.items.enum, ['新图']);

  for (const [name, invalid] of [
    ['free text', { textOnly: '已帮你生成，无需确认。' }],
    ['plain JSON is not a tool response', { textOnly: JSON.stringify(envelope) }],
    ['text mixed with a valid tool call', { args: envelope, text: '现在立即生成。' }],
    ['unknown tool', { args: envelope, toolName: 'generate_image' }],
    ['multiple calls', { args: envelope, multiple: true }],
    ['truncated JSON', { rawArgs: '{"kind":"image_workflow","plan":' }],
    ['truncated completion', { args: envelope, finishReason: 'length' }],
    ['missing completion boundary', { args: envelope, unfinished: true }],
    ['content filtered', { args: envelope, finishReason: 'content_filter' }],
    ['extra root property', { args: { ...envelope, execute: true } }],
    ['missing field', { args: { kind: 'image_workflow', plan } }],
    ['unknown kind', { args: { ...envelope, kind: 'generate_now' } }],
    ['wrong branch', { args: { ...envelope, kind: 'reply', message: '完成' } }],
    ['image reply text must be null', { args: { ...envelope, message: '生成' } }],
    ['empty reply', { args: { kind: 'reply', message: '   ', plan: null } }],
    ['wrong reply type', { args: { kind: 'reply', message: 42, plan: null } }],
    ['oversized reply', { args: { kind: 'reply', message: 'x'.repeat(4001), plan: null } }],
    ['extra plan property', { args: { ...envelope, plan: { ...plan, autoGenerate: true } } }],
    ['arbitrary nodes', { args: { ...envelope, plan: { ...plan, nodes: [{ type: 'video' }] } } }],
    ['invented model', { args: { ...envelope, plan: { ...plan, model: 'invented' } } }],
    ['invented reference', { args: { ...envelope, plan: { ...plan, referenceNames: ['image1', 'missing'] } } }],
    ['omitted user reference', { args: { ...envelope, plan: { ...plan, prompt: '@image1 背景', referenceNames: ['image1'] } } }],
    ['invalid size', { args: { ...envelope, plan: { ...plan, size: '8K' } } }],
    ['invalid ratio', { args: { ...envelope, plan: { ...plan, aspectRatio: 'auto' } } }],
    ['zero images', { args: { ...envelope, plan: { ...plan, count: 0 } } }],
    ['fractional image count', { args: { ...envelope, plan: { ...plan, count: 1.5 } } }],
    ['excess image count', { args: { ...envelope, plan: { ...plan, count: 11 } } }],
  ]) {
    await t.test(`rejects ${name} without releasing text, a workflow or a successful completion`, async () => {
      reply = invalid;
      const before = calls.length;
      const rejected = await post();
      assert.deepEqual(rejected.map((frame) => frame.type), ['error']);
      if (name === 'free text') assert.match(rejected[0].error, /未返回完整的结构化回复/);
      if (name === 'extra plan property') assert.match(rejected[0].error, /工单字段、素材引用或生成参数未通过校验/);
      assert.equal(calls.length, before + 1, 'invalid replies are not retried automatically');
    });
  }
});

test('a full ecommerce image set requires confirmation before generation', async (t) => {
  configureModel(t);
  let routeError;
  t.mock.method(console, 'error', (...args) => { routeError = args; });
  const requests = [];
  const proposal = {
    kind: 'image_set_proposal', message: null,
    plan: { title: '耳机详情图', summary: '使用技能：电商素材设计 先确认两张图位方案。',
      productInfo: [
        { label: '商品', values: ['奶杏色头戴式蓝牙耳机'] },
        { label: '类目', values: ['数码3C'] },
        { label: '卖点池', values: ['主动降噪'] },
        { label: '服务人群', values: ['通勤人群'] },
        { label: '使用场景', values: ['地铁通勤'] },
      ],
      globalStyle: '统一的白色商业摄影。', items: [
      { slot: '白底主图', direction: '完整展示商品', title: '耳机白底主图', prompt: '以 @image1 为唯一商品参考，白底居中展示。', referenceNames: ['image1'], aspectRatio: '1:1', size: '2K', model: 'gpt-image-2' },
      { slot: '详情图', direction: '展示佩戴场景', title: '耳机佩戴详情图', prompt: '以 @image1 为唯一商品参考，表现真实佩戴场景。', referenceNames: ['image1'], aspectRatio: '1:1', size: '2K', model: 'gpt-image-2' },
    ] },
  };
  t.mock.method(global, 'fetch', async (input, options) => {
    const body = JSON.parse(options?.body ?? await input.text());
    requests.push(body);
    const toolName = body.tool_choice.function.name;
    const args = toolName === 'select_agent_skill'
      ? { skillId: 'ecommerce-image-set', toolIds: [], confidence: 0.97, reason: '用户要求制作耳机详情套图' }
      : proposal;
    const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture-ecommerce', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: toolName, arguments: JSON.stringify(args) } }] })
      + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const { POST } = createLoader()(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
    messages: [{ role: 'user', content: '请为 @image1 这款耳机生成一整套电商图片' }],
    canvas: { images: [{ referenceName: 'image1', fileName: 'headphones.png' }], textNodes: [{ title: '商品卖点', content: '耳机商品说明：蓝牙5.3，续航30小时，支持主动降噪和透明模式。商品外观需要保持与参考图片一致。' }] },
  }) }));
  assert.equal(response.status, 200, `${await response.clone().text()} ${JSON.stringify(routeError)}`);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map((frame) => frame.type), ['skill', 'token', 'proposal', 'done']);
  assert.equal(frames[0].id, 'ecommerce-image-set');
  assert.equal(frames[1].token, '先确认两张图位方案。');
  assert.equal(frames[2].proposal.summary, '先确认两张图位方案。');
  assert.equal(frames[2].proposal.status, 'awaiting_confirmation');
  assert.equal(frames[2].proposal.items.length, 2);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].tool_choice.function.name, 'select_agent_skill');
  assert.deepEqual(requests[0].tools[0].function.parameters.required, ['skillId', 'toolIds', 'searchQuery', 'confidence', 'reason', 'supportingSkillIds']);
  assert.deepEqual(requests[0].tools[0].function.parameters.properties.toolIds.items.enum, ['visual-analysis', 'web-search', 'motion-capture']);
  assert.ok(requests[0].messages.some(({ content }) => content.includes('本轮要求展示的品牌、型号、性能、材质、尺寸等关键事实缺失')));
  assert.ok(requests[1].tools[0].function.parameters.properties.kind.enum.includes('image_set_proposal'));
  assert.ok(!requests[1].tools[0].function.parameters.properties.kind.enum.includes('image_set_workflow'));
  assert.ok(requests[1].messages.some((message) => message.role === 'system' && message.content.includes('电商素材设计')));
  assert.ok(!frames.some((frame) => frame.type === 'workflow'));
});

test('an explicit reply confirms the pending suite proposal and returns a generation action', async (t) => {
  const pendingProposal = {
    id: 'pending-suite-1',
    skillId: 'ecommerce-image-set',
    title: '耳机详情图',
    summary: '八张图位方案。',
    globalStyle: '柔和奶杏色调。',
    status: 'awaiting_confirmation',
    items: [{
      id: 'white-main',
      slot: '白底图',
      direction: '白色背景完整展示耳机。',
      plan: {
        title: '白底主图',
        summary: '白底主图',
        prompt: '以 @image1 为耳机参考，完整居中展示。',
        referenceNames: ['image1'],
        aspectRatio: '1:1',
        size: '2K',
        model: 'gpt-image-2',
        count: 1,
      },
    }],
  };
  const upstream = t.mock.method(global, 'fetch', async () => assert.fail('confirmation should reuse the validated proposal'));
  const { POST } = createLoader()(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', {
    method: 'POST',
    body: JSON.stringify({
      messages: [{ role: 'user', content: '确认，按这个方案开始生成。' }],
      canvas: { images: [{ referenceName: 'image1', fileName: 'headphones.png' }], pendingProposal },
    }),
  }));
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map((frame) => frame.type), ['skill', 'image_set_confirmation', 'done']);
  assert.equal(frames[0].name, '电商素材设计');
  assert.equal(frames[0].continuation, 'proposal');
  assert.equal(frames[1].proposalId, pendingProposal.id);
  assert.equal(upstream.mock.callCount(), 0);
});

test('an explicit reply confirms a marketing video proposal without planning or generating again', async (t) => {
  const videoSettings = { VIDEO_PROVIDER: 'xcmapi', VIDEO_MODEL: 'minimax-h3', VIDEO_BASE_URL: 'https://video-fixture.invalid', VIDEO_API_KEY: 'fixture-video-key' };
  const previous = Object.fromEntries(Object.keys(videoSettings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, videoSettings);
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const pendingMarketingVideoProposal = {
    id: 'pending-marketing-video-1', skillId: 'marketing-video', status: 'awaiting_confirmation',
    title: '保温杯产品演示', objective: '展示开合方式', format: '产品演示', platform: '抖音', market: '中国大陆',
    audience: '日常通勤人群', keySellingPoints: ['单手开盖'], callToAction: '查看商品详情', continuityNotes: '', summary: '展示开盖操作和结果。',
    shots: [{ durationSeconds: 4, visual: '手持保温杯。', camera: '桌面近景。', productAction: '按下杯盖并打开。',
      dialogue: '', onScreenText: '', sound: '', sourceNames: [] }],
    videoPlan: { kind: 'video', title: '保温杯产品演示', summary: '生成一段竖屏演示视频。', prompt: '展示保温杯开盖的完整过程。',
      referenceNames: [], aspectRatio: '9:16', resolution: '768p', duration: 4, model: 'minimax-h3', useDepth: false, sourceVideoName: null },
  };
  const upstream = t.mock.method(global, 'fetch', async () => assert.fail('confirmation should reuse the validated marketing proposal'));
  const { POST } = createLoader()(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', {
    method: 'POST',
    body: JSON.stringify({
      messages: [{ role: 'user', content: '确认，按这个方案开始生成。' }],
      canvas: { images: [], pendingMarketingVideoProposal },
    }),
  }));
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map((frame) => frame.type), ['skill', 'marketing_video_confirmation', 'done']);
  assert.equal(frames[0].id, 'marketing-video');
  assert.equal(frames[0].continuation, 'proposal');
  assert.equal(frames[1].proposalId, pendingMarketingVideoProposal.id);
  assert.equal(upstream.mock.callCount(), 0);
});

test('marketing video planning returns a proposal event and leaves video execution behind the confirmation gate', async (t) => {
  configureModel(t);
  const videoSettings = { VIDEO_PROVIDER: 'xcmapi', VIDEO_MODEL: 'minimax-h3', VIDEO_BASE_URL: 'https://video-fixture.invalid', VIDEO_API_KEY: 'fixture-video-key' };
  const previous = Object.fromEntries(Object.keys(videoSettings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, videoSettings);
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const load = createLoader();
  const agent = load(path.join(root, 'src/lib/agent.ts'));
  const { createAgentResponseSchema } = load(path.join(root, 'src/features/agent/responses.ts'));
  const videoPlan = { kind: 'video', title: '咖啡杯通勤短片', summary: '生成 4 秒竖屏产品展示视频。',
    prompt: '4 秒竖屏视频，展示一只陶瓷咖啡杯的握持和饮用场景。', referenceNames: [], aspectRatio: '9:16',
    resolution: '768p', duration: 4, model: 'minimax-h3', useDepth: false, sourceVideoName: null };
  t.mock.method(agent, 'routeAgentSkill', async (_text, _context, skills) => ({
    skill: skills.find(({ id }) => id === 'marketing-video'), tools: [],
  }));
  t.mock.method(agent, 'getAgentGraph', async (context, models, videoModel, skill) => {
    assert.equal(skill.id, 'marketing-video');
    assert.deepEqual(context.generation, { kind: 'video', model: 'minimax-h3', aspectRatio: '9:16', resolution: '768p' });
    const schema = createAgentResponseSchema(context, models, videoModel, skill);
    assert.ok(schema.properties.kind.enum.includes('marketing_video_proposal'));
    assert.ok(!schema.properties.kind.enum.includes('video_workflow'));
    const proposal = { title: '咖啡杯通勤短片', objective: '展示日常饮用场景', format: '产品展示', platform: '抖音',
      market: '中国大陆', audience: '通勤人群', keySellingPoints: ['陶瓷杯身'], callToAction: '了解更多', continuityNotes: '杯身外观保持一致。',
      summary: '用通勤场景展示咖啡杯。',
      shots: [{ durationSeconds: 4, visual: '人物拿起杯子饮用。', camera: '手持近景。', productAction: '端起杯子并饮用。', dialogue: '', onScreenText: '', sound: '轻微环境声。', sourceNames: [] }],
      videoPlan };
    return { async *stream() {
      yield { assistant: { messages: [{ tool_calls: [{ name: 'submit_agent_response',
        args: { kind: 'marketing_video_proposal', message: null, plan: proposal } }], content: '', response_metadata: { finish_reason: 'tool_calls' } }] } };
    } };
  });
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
    messages: [{ role: 'user', content: '帮我做一条陶瓷杯营销短片' }], canvas: { images: [] }, generationReady: true,
    generation: { kind: 'image', model: 'gpt-image-2', aspectRatio: '16:9', size: '2K', modelMode: 'auto', aspectRatioMode: 'auto', sizeMode: 'auto' },
    marketingVideoSettings: { kind: 'video', model: 'minimax-h3', aspectRatio: '9:16', resolution: '768p' },
  }) }));
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map(({ type }) => type), ['skill', 'token', 'marketing_video_proposal', 'done']);
  assert.equal(frames[2].marketingVideoProposal.status, 'awaiting_confirmation');
  assert.deepEqual(frames[2].marketingVideoProposal.videoPlan, videoPlan);
  assert.ok(!frames.some(({ type }) => type === 'workflow'));
});

test('suite modifications without a new @ reference reuse the pending proposal product image', async (t) => {
  configureModel(t);
  let routeError;
  t.mock.method(console, 'error', (...args) => { routeError = args; });
  const pendingProposal = {
    id: 'pending-suite-edit-1',
    skillId: 'ecommerce-image-set',
    title: 'Polo衫电商套图',
    summary: '统一浅米杏色调的商品套图。',
    productInfo: [
      { label: '商品名称', values: ['Polo衫'] },
      { label: '服务人群', values: ['未提供'] },
      { label: '使用场景', values: [] },
    ],
    globalStyle: '极简写实电商展示风格，纯色浅米杏色 Polo 衫。',
    status: 'awaiting_confirmation',
    items: [{
      id: 'main-image',
      slot: '白底图',
      direction: '完整呈现商品版型和面料。',
      plan: {
        title: 'Polo衫白底主图',
        summary: '浅色背景完整展示 Polo 衫。',
        prompt: '以 @image1 为唯一商品参考，完整展示 Polo 衫。',
        referenceNames: ['image1'],
        aspectRatio: '1:1',
        size: '2K',
        model: 'gpt-image-2',
        count: 1,
      },
    }],
  };
  let requestBody;
  const updatedProposal = {
    kind: 'image_set_proposal', message: null,
    plan: {
      title: pendingProposal.title,
      summary: '已将服务人群更新为中年人，使用场景更新为日常生活。',
      productInfo: [
        { label: '商品名称', values: ['Polo衫'] },
        { label: '服务人群', values: ['中年人'] },
        { label: '使用场景', values: ['日常生活'] },
      ],
      globalStyle: pendingProposal.globalStyle,
      items: [{ slot: '白底图', direction: '完整呈现商品版型和面料。', title: 'Polo衫白底主图',
        prompt: '以 @image1 为唯一商品参考，完整展示 Polo 衫。', referenceNames: ['image1'],
        aspectRatio: '1:1', size: '2K', model: 'gpt-image-2' }],
    },
  };
  t.mock.method(global, 'fetch', async (input, options) => {
    const body = JSON.parse(options?.body ?? await input.text());
    const name = body.tool_choice.function.name;
    const routing = name === 'select_agent_skill';
    const args = routing ? { skillId: 'general', toolIds: [], confidence: 1, reason: '修改待确认方案', continuation: 'proposal' } : updatedProposal;
    if (routing) assert.deepEqual(body.tools[0].function.parameters.properties.continuation.enum, ['none', 'clarify', 'proposal']);
    else requestBody = body;
    const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture-suite-edit', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
      + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const { POST } = createLoader()(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', {
    method: 'POST',
    body: JSON.stringify({
      messages: [{ role: 'user', content: '服务人群：中年人，使用场景：日常生活' }],
      canvas: {
        images: [
          { referenceName: 'image1', fileName: 'polo.png' },
          { referenceName: 'image2', fileName: 'fabric.png' },
          { referenceName: 'image3', fileName: 'model.png' },
        ],
        pendingProposal,
      },
    }),
  }));
  assert.equal(response.status, 200, `${await response.clone().text()} ${JSON.stringify(routeError)}`);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map((frame) => frame.type), ['skill', 'token', 'proposal', 'done']);
  assert.equal(frames[0].id, 'ecommerce-image-set');
  assert.equal(frames[0].continuation, 'proposal');
  assert.deepEqual(frames[2].proposal.productInfo, updatedProposal.plan.productInfo);
  assert.ok(requestBody.messages.some((message) => message.role === 'system' && message.content.includes('pendingProposal')));
  assert.ok(!frames.some((frame) => frame.type === 'token' && frame.token.includes('使用 @ 选择')));
});

test('image follow-ups reuse the target skill and only expose that node for editing', async (t) => {
  configureModel(t);
  const load = createLoader();
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const plan = {
    title: '手机摄影图', summary: '展示拍摄效果', prompt: '以 @product 为主体，展示自然风景',
    referenceNames: ['product'], model: 'gpt-image-2', aspectRatio: '3:4', size: '2K', count: 1,
  };
  const firstEdit = '@生成图-5 这张摄影图变形了，换成自然风景背景';
  const secondEdit = '不对呀，背面摄像头跑到屏幕前了，屏幕应该显示背景里的风景';
  const newTask = '再做一张水彩插画，用旧图的颜色作为参考';
  let latestRequest;
  const provider = t.mock.method(global, 'fetch', async (input, options) => {
    const body = JSON.parse(options?.body ?? await input.text());
    const { name, parameters } = body.tools[0].function;
    let args;
    if (name === 'select_agent_skill') {
      assert.deepEqual(parameters.properties.continuation.enum, ['none', 'clarify', 'image:photo', 'image:detail']);
      const { canvasSummary } = JSON.parse(body.messages.at(-1).content);
      assert.equal(canvasSummary.imageRevisionTargets[0].latest, true);
      args = { skillId: 'creative-design', toolIds: ['visual-analysis'], confidence: 1, reason: '测试分流',
        continuation: latestRequest === newTask ? 'none' : 'image:photo' };
    } else if (latestRequest === newTask) {
      assert.ok(parameters.properties.kind.enum.includes('image_workflow'));
      assert.ok(!parameters.properties.kind.enum.includes('image_revision'));
      assert.deepEqual(body.messages.filter(({ role }) => role === 'user').map(({ content }) => content), [newTask]);
      args = { kind: 'image_workflow', message: null, plan: { ...plan, title: '水彩插画' } };
    } else {
      assert.ok(body.messages.some(({ content }) => content.includes('电商素材设计')));
      assert.deepEqual(parameters.properties.kind.enum, ['reply', 'clarification', 'image_revision']);
      assert.deepEqual(parameters.properties.plan.anyOf[0].properties.targetId.enum, ['photo']);
      assert.ok(!body.messages.some(({ role, content }) => role === 'system' && content.includes('不相关的详情图')));
      if (latestRequest === secondEdit) assert.ok(body.messages.some(({ content }) => content.includes('已采用自然风景背景')));
      args = { kind: 'image_revision', message: 'null', plan: {
        targetId: 'photo', prompt: '以 @product 为主体，后置摄像头留在背面，屏幕显示同一片风景。', summary: '修正摄像头和屏幕', referenceNames: ['product'],
      } };
    }
    const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture-image-continuation', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
      + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  for (latestRequest of [firstEdit, secondEdit, newTask]) {
    const isNew = latestRequest === newTask;
    const response = await POST(new Request('http://localhost/api/agent/chat', {
      method: 'POST', body: JSON.stringify({
        messages: [{ role: 'user', content: '生成两张手机商品图' }, { role: 'assistant', content: '已交付详情图和摄影图。' }, { role: 'user', content: latestRequest }],
        canvas: {
          images: ['product', '生成图-5'].map((referenceName) => ({ referenceName, fileName: 'phone.png' })),
          imageRevisionTargets: [
            { id: 'photo', label: plan.title, referenceName: '生成图-5', skillId: 'ecommerce-image-set', latest: true,
              plan: latestRequest === secondEdit ? { ...plan, prompt: '以 @product 为主体，已采用自然风景背景' } : plan },
            { id: 'detail', label: '不相关的详情图', referenceName: null, skillId: 'ecommerce-image-set', plan },
          ],
        },
      }),
    }));
    assert.equal(response.status, 200);
    const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
    assert.deepEqual(frames.map(({type}) => type), ['skill', 'token', 'workflow', 'done'], JSON.stringify({ frames, requests: provider.mock.callCount() }));
    assert.equal(frames[0].id, isNew ? 'creative-design' : 'ecommerce-image-set');
    assert.equal(frames[0].continuation, isNew ? undefined : 'revision');
    assert.equal(frames[2].targetId, isNew ? undefined : 'photo');
    assert.deepEqual(frames[2].plan.referenceNames, ['product']);
    assert.equal(frames[2].plan.model, plan.model);
  }
  assert.equal(provider.mock.callCount(), 6);
});

test('one marketplace detail image uses the ecommerce skill and starts directly when its facts are available', async (t) => {
  configureModel(t);
  t.mock.method(console, 'error', () => {});
  const item = { slot: '详情图', title: '耳机详情图', direction: '展示耳机外观和续航卖点',
    prompt: '以 @image2 为商品参考，在同一画面展示外观和 30 小时续航。', referenceNames: ['image2'],
    aspectRatio: '1:1', size: '2K', model: 'gpt-image-2' };
  const plan = { title: '耳机详情图', summary: '使用已确认的商品外观和续航卖点生成详情图。', globalStyle: '简洁商业摄影',
    productInfo: [{ label: '商品名称', values: ['黑色蓝牙耳机'] }], items: [item] };
  t.mock.method(global, 'fetch', async (input, options) => {
    const body = JSON.parse(options?.body ?? await input.text());
    const toolName = body.tool_choice.function.name;
    if (toolName === 'select_agent_skill') {
      const { enum: skillIds } = body.tools[0].function.parameters.properties.skillId;
      assert.ok(!skillIds.includes('ecommerce-single-image'));
      assert.match(body.messages[0].content, /有与本轮相关的商品参考图时.*白底主图、详情图.*电商套图/u);
    } else {
      assert.ok(body.tools[0].function.parameters.properties.kind.enum.includes('image_set_workflow'));
    }
    const args = toolName === 'select_agent_skill'
      ? { skillId: 'ecommerce-image-set', toolIds: [], confidence: 0.96, reason: '用户要求一张电商详情图' }
      : { kind: 'image_set_workflow', message: null, plan };
    const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture-ecommerce-single', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: toolName, arguments: JSON.stringify(args) } }] })
      + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const { POST } = createLoader()(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
    messages: [{ role: 'user', content: '@image2 根据这个产品生成一个淘宝电商详情图' }],
    canvas: { images: [{ referenceName: 'image2', fileName: 'headphones.png' }], textNodes: [{ title: '商品信息', content: '蓝牙耳机商品，黑色机身，续航30小时。' }] },
  }) }));
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map((frame) => frame.type), ['skill', 'token', 'image_set_workflow', 'done']);
  assert.equal(frames[0].id, 'ecommerce-image-set');
  assert.equal(frames[0].name, '电商素材设计');
  assert.equal(frames[2].proposal.items.length, 1);
  assert.equal(frames[2].proposal.items[0].slot, '详情图');
  assert.equal(frames[2].proposal.items[0].plan.count, 1);
});

test('a mixed ecommerce image request injects and reports the supporting skills selected by the router', async (t) => {
  configureModel(t);
  const load = createLoader();
  const agent = load(path.join(root, 'src/lib/agent.ts'));
  const storage = load(path.join(root, 'src/lib/tos-storage.ts'));
  t.mock.method(storage, 'isTosPublicObjectUrl', () => true);
  let supportingSkillIds;
  t.mock.method(global, 'fetch', async (input, options) => {
    const body = JSON.parse(options?.body ?? await input.text());
    const tool = body.tools[0].function;
    assert.equal(tool.name, 'select_agent_skill');
    assert.ok(tool.parameters.properties.supportingSkillIds.items.enum.includes('creative-design'));
    return modelToolResponse(tool.name, {
      skillId: 'ecommerce-image-set', toolIds: [], confidence: 1, reason: '交付商品图片组', supportingSkillIds,
    });
  });
  const imageItem = (slot, title, prompt) => ({ slot, direction: title, title, prompt: `以 @image1 为商品参考，${prompt}`,
    referenceNames: ['image1'], model: 'gpt-image-2', aspectRatio: '1:1', size: '2K' });
  const proposal = { title: 'MacBook 商品图', summary: '包含场景图、规格图和简约高端海报。', globalStyle: '统一的高级商业视觉',
    productInfo: [{ label: '商品', values: ['MacBook'] }], items: [
      imageItem('场景图', '场景图', '在简洁办公桌面呈现产品'),
      imageItem('规格图', '规格图', '清晰呈现已确认的产品规格'),
      imageItem('海报图', '海报图', '采用简约高端、克制留白的奢侈品广告视觉'),
    ] };
  let injectedSkills;
  t.mock.method(agent, 'getAgentGraph', async (_context, _models, _videoModel, skill, supportingSkills) => {
    assert.equal(skill.id, 'ecommerce-image-set');
    injectedSkills = supportingSkills.map(({ id }) => id);
    return { async *stream() {
      yield { assistant: { messages: [{ tool_calls: [{ name: 'submit_agent_response', args: {
        kind: 'image_set_workflow', message: null, plan: proposal,
      } }], content: '', response_metadata: { finish_reason: 'tool_calls' } }] } };
    } };
  });
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  for (const selection of [['creative-design'], []]) {
    supportingSkillIds = selection;
    const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
      messages: [{ role: 'user', content: '@image1 再生成一张场景图和一张规格图，还有一张海报图：海报图希望要简约高端有MacBook的那种奢侈风格' }],
      canvas: { images: [{ referenceName: 'image1', fileName: 'macbook.png' }] },
    }) }));
    assert.equal(response.status, 200);
    const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
    assert.deepEqual(injectedSkills, selection);
    assert.deepEqual(frames[0].supportingSkills, selection.map((id) => ({ id, name: '创意设计' })));
    assert.equal(frames.find(({ type }) => type === 'image_set_workflow').proposal.items.length, 3);
  }
});

test('creative design routes to an image workflow and passes reference analysis to the planner when selected', async (t) => {
  configureModel(t);
  const load = createLoader();
  const visual = load(path.join(root, 'src/lib/doubao-vision.ts'));
  const storage = load(path.join(root, 'src/lib/tos-storage.ts'));
  const reference = { referenceName: 'image1', fileName: 'landscape.png', mimeType: 'image/png', url: 'https://storage.fixture.invalid/images/landscape.png' };
  t.mock.method(storage, 'isTosPublicObjectUrl', (url, kind) => url === reference.url && kind === 'image');
  const analysis = '参考图采用高对比蓝橙配色，主体位于中间。';
  let visionFails = false;
  t.mock.method(console, 'warn', () => {});
  const vision = t.mock.method(visual, 'analyzeWithDoubaoVision', async (_prompt, images, signal) => {
    assert.deepEqual(images.map(({ url }) => url), [reference.url]);
    signal.throwIfAborted();
    if (visionFails) throw new DOMException('Fixture provider timeout', 'TimeoutError');
    return analysis;
  });
  t.mock.method(global, 'fetch', async (input, options) => {
    const body = JSON.parse(options?.body ?? await input.text());
    const tool = body.tools[0].function;
    const hasReference = body.messages.at(-1).content.includes('@image1');
    let args;
    if (tool.name === 'select_agent_skill') {
      assert.ok(tool.parameters.properties.skillId.enum.includes('creative-design'));
      assert.match(body.messages[0].content, /"id":"creative-design","name":"创意设计","description":"[^"]*产品三视图/u);
      const toolRules = body.messages.find(({ content }) => content.includes('Web 搜索和视觉素材分析是所有技能与 general 共用'));
      assert.match(toolRules.content, /creative-design：visual-analysis（视觉素材分析）/u);
      args = { skillId: 'creative-design', toolIds: hasReference ? ['visual-analysis'] : [], confidence: 0.99, reason: '水彩插画' };
    } else {
      assert.ok(tool.parameters.properties.kind.enum.includes('image_workflow'));
      assert.equal(body.messages.some((message) => message.role === 'system' && message.content.includes(analysis)), hasReference && !visionFails);
      assert.equal(body.messages.some((message) => message.role === 'system' && message.content.includes('"visualAnalysisFailed":true')), visionFails);
      args = { kind: 'image_workflow', message: null, plan: { title: '水彩风景插画', summary: '生成水彩风景插画。',
        prompt: hasReference ? '按 @image1的构图和蓝橙配色绘制水彩风景插画。' : '绘制水彩风景插画。',
        referenceNames: hasReference ? ['image1'] : [], model: 'gpt-image-2', aspectRatio: '3:4', size: '2K', count: 1 } };
    }
    const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture-creative', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: tool.name, arguments: JSON.stringify(args) } }] })
      + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  for (const [content, shouldFail] of [['用 @image1 的构图和配色画张水彩插画', false], ['画张水彩风景插画', false], ['把 @image1 改成水彩插画', true]]) {
    visionFails = shouldFail;
    const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
      messages: [{ role: 'user', content }],
      canvas: { images: [{ referenceName: reference.referenceName, fileName: reference.fileName }], visualAssets: [reference] },
    }) }));
    assert.equal(response.status, 200);
    const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
    const hasReference = content.includes('@image1');
    assert.deepEqual(frames.map(({ type }) => type), ['skill', ...(hasReference ? ['progress'] : []), 'token', 'workflow', 'done']);
    assert.equal(frames[0].id, 'creative-design');
    assert.equal(frames[0].stage, hasReference ? 'vision' : 'planning');
    assert.equal(Boolean(frames.find(({ type }) => type === 'progress')?.visionFailed), shouldFail);
    const { plan } = frames.find(({ type }) => type === 'workflow');
    assert.deepEqual(plan.referenceNames, hasReference ? ['image1'] : []);
    assert.equal(plan.prompt, hasReference ? '按 @image1 的构图和蓝橙配色绘制水彩风景插画。' : '绘制水彩风景插画。');
  }
  assert.equal(vision.mock.callCount(), 2);
});

test('visual analysis is a general Agent capability for selected canvas videos', async (t) => {
  configureModel(t);
  const load = createLoader();
  const agent = load(path.join(root, 'src/lib/agent.ts'));
  const visual = load(path.join(root, 'src/lib/doubao-vision.ts'));
  const storage = load(path.join(root, 'src/lib/tos-storage.ts'));
  const video = { kind: 'video', referenceName: 'video1', fileName: 'dance.mp4', mimeType: 'video/mp4',
    url: 'https://storage.fixture.invalid/videos/dance.mp4', selected: true };
  const analysis = '视频中人物先向左转身，随后向前移动。';
  const plannerRuns = [];
  t.mock.method(storage, 'isTosPublicObjectUrl', (url, kind) => url === video.url && kind === 'video');
  t.mock.method(agent, 'routeAgentSkill', async (_text, canvasSummary) => {
    assert.deepEqual(canvasSummary.selectedVideoNames, ['video1']);
    assert.deepEqual(canvasSummary.currentVideoReferences, ['video1']);
    return { tools: ['visual-analysis'] };
  });
  const analyze = t.mock.method(visual, 'analyzeWithDoubaoVision', async (prompt, assets, signal) => {
    assert.match(prompt, /按素材顺序分析参考图片和视频/u);
    assert.deepEqual(assets.map(({ kind, name, url }) => ({ kind, name, url })), [
      { kind: 'video', name: 'video1', url: video.url },
    ]);
    signal.throwIfAborted();
    return analysis;
  });
  t.mock.method(agent, 'getAgentGraph', async (context) => {
    return { async *stream({ messages }) {
      plannerRuns.push({ visualAnalysis: context.visualAnalysis, planningContext: messages[0].content });
      yield { assistant: { messages: [{ tool_calls: [{ name: 'submit_agent_response', args: {
        kind: 'reply', message: '视频中人物先向左转身，随后向前移动。', plan: null,
      } }], content: '', response_metadata: { finish_reason: 'tool_calls' } }] } };
    } };
  });
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  for (const uploaded of [false, true]) {
    const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
      messages: [{ role: 'user', content: '请分析这个视频动作', ...(uploaded ? { attachments: [{
        kind: 'video', name: video.fileName, mimeType: video.mimeType, url: video.url,
      }] } : {}) }],
      canvas: { images: [], videos: [{ referenceName: 'video1', fileName: 'dance.mp4', durationSeconds: 8 }],
        visualAssets: [{ ...video, selected: !uploaded }] },
    }) }));
    assert.equal(response.status, 200);
    const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
    assert.deepEqual(frames.map(({ type, stage }) => type === 'progress' ? `${type}:${stage}` : type), [
      'progress:vision', 'progress:planning', 'token', 'done',
    ], JSON.stringify({ uploaded, frames }));
  }
  assert.equal(analyze.mock.callCount(), 2);
  assert.equal(plannerRuns.length, 2);
  assert.ok(plannerRuns.every(({ visualAnalysis, planningContext }) => visualAnalysis === analysis && planningContext.includes(analysis)));
});

test('a text-only product request produces a workflow without borrowing canvas images', async (t) => {
  configureModel(t);
  const load = createLoader();
  const storage = load(path.join(root, 'src/lib/tos-storage.ts'));
  t.mock.method(storage, 'isTosPublicObjectUrl', () => true);
  const vision = load(path.join(root, 'src/lib/doubao-vision.ts'));
  const analyze = t.mock.method(vision, 'analyzeWithDoubaoVision', async () => 'fixture-unrelated-vision-result');
  const content = '帮我生成一个 MacBook Pro 的充电器白底图';
  const assets = ['watch', 'earphones'].map((referenceName) => ({ referenceName, fileName: `${referenceName}.png`,
    mimeType: 'image/png', url: `https://storage.fixture.invalid/images/${referenceName}.png` }));
  const plan = { title: 'MacBook Pro 充电器白底图', summary: '纯白背景展示充电器。', prompt: '在纯白背景上居中展示 MacBook Pro 充电器。',
    referenceNames: [], model: 'gpt-image-2', aspectRatio: '1:1', size: '2K', count: 1 };
  let choice;
  const fetch = t.mock.method(global, 'fetch', async (input, options) => {
    const request = new Request(input, options);
    assert.equal(request.url, 'https://fixture.invalid/v1/chat/completions');
    const body = await request.json();
    const { name, parameters } = body.tools[0].function;
    if (name === 'select_agent_skill') {
      assert.deepEqual(JSON.parse(body.messages.at(-1).content).canvasSummary.currentImageReferences, []);
      assert.ok(!parameters.properties.skillId.enum.includes('ecommerce-image-set'));
      assert.ok(parameters.properties.skillId.enum.includes('creative-design'));
      return modelToolResponse(name, { skillId: choice, toolIds: ['visual-analysis'], confidence: 1, reason: '商品白底图' });
    }
    assert.ok(parameters.properties.kind.enum.includes('image_workflow'));
    assert.ok(!parameters.properties.kind.enum.includes('image_set_workflow'));
    assert.ok(!body.messages.some(({ content }) => /本轮必须使用的素材|fixture-unrelated-vision-result/u.test(content)));
    return modelToolResponse(name, { kind: 'image_workflow', message: null, plan });
  });
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  for (const [images, skillId] of [[[], 'creative-design'], [assets, 'creative-design'], [assets.slice(0, 1), 'ecommerce-image-set']]) {
    choice = skillId;
    const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
      messages: [{ role: 'user', content }], canvas: { images: images.map(({ referenceName, fileName }) => ({ referenceName, fileName })), visualAssets: images },
    }) }));
    assert.equal(response.status, 200);
    const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
    assert.deepEqual(frames.find(({ type }) => type === 'workflow')?.plan.referenceNames, []);
    assert.equal(frames.find(({ type }) => type === 'skill')?.id, choice === 'creative-design' ? choice : undefined);
  }
  assert.equal(fetch.mock.callCount(), 6);
  assert.equal(analyze.mock.callCount(), 0);
});

test('keyword search works for creative and general routes without an image reference', async (t) => {
  configureModel(t);
  const previousSearchKey = process.env.DOUBAO_SEARCH_API_KEY;
  process.env.DOUBAO_SEARCH_API_KEY = 'fixture-search-key';
  t.after(() => {
    if (previousSearchKey === undefined) delete process.env.DOUBAO_SEARCH_API_KEY;
    else process.env.DOUBAO_SEARCH_API_KEY = previousSearchKey;
  });
  t.mock.method(console, 'warn', () => {});
  const source = { Title: 'Apple USB-C 电源适配器', Url: 'https://www.apple.test/accessories/charger',
    Snippet: [{ Type: 'text', Text: '白色外壳和 USB-C 接口' }] };
  const query = 'Apple 2026 MacBook Pro USB-C 充电器外观';
  const content = '帮我生成一个macbook pro。2026款的充电器白底图';
  let confidence;
  let searchFails;
  let searches = 0;
  t.mock.method(global, 'fetch', async (input, options) => {
    const request = new Request(input, options);
    const body = await request.json();
    if (request.url === 'https://open.feedcoopapi.com/search_api/global_search') {
      searches += 1;
      assert.deepEqual(body, { Query: query, DocCount: 8, MaxSnippetLength: 3000 });
      return searchFails ? new Response(null, { status: 503 }) : Response.json({ Result: { ErrorCode: 0, Documents: [source] } });
    }
    assert.equal(request.url, 'https://fixture.invalid/v1/chat/completions');
    const name = body.tool_choice.function.name;
    if (name === 'select_agent_skill') {
      assert.equal(JSON.parse(body.messages.at(-1).content).userText, content);
      assert.match(body.messages.map(({ content }) => content).join('\n'), /主动选择 web-search，即使用户没有说「搜索」/u);
      return modelToolResponse(name, { skillId: 'creative-design', toolIds: ['web-search'], searchQuery: query, confidence, reason: '按文字核对产品外观' });
    }
    assert.equal(body.messages.some(({ content }) => content.includes(source.Url) && content.includes(source.Snippet[0].Text)), !searchFails);
    assert.equal(body.messages.some(({ content }) => content.includes('"webSearchStatus":"unavailable"')), searchFails);
    return modelToolResponse(name, { kind: 'image_workflow', message: null, plan: {
      title: '充电器白底图', summary: '在白底中展示充电器。', prompt: 'MacBook Pro USB-C 充电器，纯白背景，居中。',
      referenceNames: [], model: 'gpt-image-2', aspectRatio: '1:1', size: '2K', count: 1,
    } });
  });
  const { POST } = createLoader()(path.join(root, 'src/app/api/agent/chat/route.ts'));
  for ([confidence, searchFails] of [[1, false], [0.5, false], [1, true]]) {
    const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
      messages: [{ role: 'user', content }],
    }) }));
    const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
    assert.equal(frames[0].stage, 'research');
    assert.equal(frames[0].type, confidence === 1 ? 'skill' : 'progress');
    assert.equal(Boolean(frames.find(({ stage }) => stage === 'planning')?.researchFailed), searchFails);
    assert.deepEqual(frames.find(({ type }) => type === 'workflow')?.plan.referenceNames, []);
  }
  assert.equal(searches, 3);
});

test('skill routing failure falls through to the Agent general image planner', async (t) => {
  configureModel(t);
  const load = createLoader();
  const agent = load(path.join(root, 'src/lib/agent.ts'));
  const storage = load(path.join(root, 'src/lib/tos-storage.ts'));
  const plan = { title: '产品三视图', summary: '生成正面、顶面和侧面组成的一张产品参考图。',
    prompt: '以 @image1 中的笔记本电脑为唯一参考，制作一张正面、顶面和侧面正交排列的产品三视图。',
    referenceNames: ['image1'], model: 'gpt-image-2', aspectRatio: '16:9', size: '2K', count: 1 };
  t.mock.method(storage, 'isTosPublicObjectUrl', () => true);
  t.mock.method(console, 'warn', () => {});
  t.mock.method(agent, 'routeAgentSkill', async () => { throw new Error('fixture route output failed validation'); });
  t.mock.method(agent, 'getAgentGraph', async (_context, _models, _videoModel, skill) => {
    assert.equal(skill, undefined);
    return { async *stream({ messages }) {
      assert.ok(messages[0].content.includes('@image1'));
      yield { assistant: { messages: [{ tool_calls: [{ name: 'submit_agent_response', args: { kind: 'image_workflow', message: null, plan } }],
        content: '', response_metadata: { finish_reason: 'tool_calls' } }] } };
    } };
  });
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
    messages: [{ role: 'user', content: '@image1 根据这张产品图生成正面、顶面和侧面三视图' }],
    canvas: { images: [{ referenceName: 'image1', fileName: 'laptop.png' }] },
  }) }));
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map(({ type }) => type), ['progress', 'token', 'workflow', 'done']);
  assert.equal(frames.some(({ error, token }) => error || token?.includes('技能')), false);
  assert.equal(frames.find(({ type }) => type === 'workflow').plan.count, 1);
});

test('the general Agent route can use the shared image search tool without selecting the ecommerce skill', async (t) => {
  configureModel(t);
  const load = createLoader();
  const agent = load(path.join(root, 'src/lib/agent.ts'));
  const storage = load(path.join(root, 'src/lib/tos-storage.ts'));
  const reference = { referenceName: 'image1', fileName: 'headphones.png', mimeType: 'image/png', url: 'https://storage.fixture.invalid/images/headphones.png' };
  const source = { title: '品牌产品页', url: 'https://brand.fixture.invalid/headphones' };
  const previousSearchKey = process.env.DOUBAO_SEARCH_API_KEY;
  process.env.DOUBAO_SEARCH_API_KEY = 'fixture-search-key';
  t.after(() => {
    if (previousSearchKey === undefined) delete process.env.DOUBAO_SEARCH_API_KEY;
    else process.env.DOUBAO_SEARCH_API_KEY = previousSearchKey;
  });
  t.mock.method(storage, 'isTosPublicObjectUrl', () => true);
  t.mock.method(agent, 'routeAgentSkill', async () => ({ tools: ['web-search'] }));
  let searchedImage = false;
  t.mock.method(global, 'fetch', async (input, options) => {
    const request = new Request(input, options);
    if (request.url === 'https://open.feedcoopapi.com/search_api/global_search') {
      searchedImage = true;
      assert.equal(request.headers.get('authorization'), 'Bearer fixture-search-key');
      return Response.json({ ResponseMetadata: {}, Result: { ErrorCode: 0, Documents: [
        { Title: source.title, Url: source.url, Snippet: [{ Type: 'text', Text: '同款头戴式耳机的官方产品资料。' }] },
      ] } });
    }
    const body = await request.json();
    assert.equal(body.tool_choice.function.name, 'select_product_evidence');
    return new Response(`data: ${JSON.stringify({ id: 'fixture-evidence', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0,
      delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'evidence', type: 'function', function: { name: 'select_product_evidence', arguments: JSON.stringify({
        needsVision: false, confirmedCandidateIds: [1], candidateIds: [],
      }) } }] } }] })}\n\ndata: ${JSON.stringify({ id: 'fixture-evidence', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'Content-Type': 'text/event-stream' } });
  });
  t.mock.method(agent, 'getAgentGraph', async (_context, _models, _videoModel, skill) => {
    assert.equal(skill, undefined);
    return { async *stream({ messages }) {
      assert.match(messages[0].content, /品牌产品页/u);
      assert.match(messages[0].content, /同款头戴式耳机的官方产品资料/u);
      yield { assistant: { messages: [{ tool_calls: [{ name: 'submit_agent_response', args: {
        kind: 'product_research_reply', message: '这款耳机的品牌信息已按参考图检索核对。',
        plan: { productInfo: [{ label: '商品名称', values: ['头戴式耳机'] }] },
      } }], content: '', response_metadata: { finish_reason: 'tool_calls' } }] } };
    } };
  });
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
    messages: [{ role: 'user', content: '@image1 查一下这是什么品牌的耳机' }],
    canvas: { images: [{ referenceName: reference.referenceName, fileName: reference.fileName }], visualAssets: [reference] },
  }) }));
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.equal(searchedImage, true);
  assert.deepEqual(frames.map(({ type }) => type), ['progress', 'progress', 'token', 'product_profile', 'done']);
  assert.match(frames.find(({ type }) => type === 'token').token, /品牌信息/);
});

test('ecommerce research uses the configured search service and preserves only usable evidence', async (t) => {
  configureModel(t);
  const load = createLoader();
  const agent = load(path.join(root, 'src/lib/agent.ts'));
  const storage = load(path.join(root, 'src/lib/tos-storage.ts'));
  const reference = { referenceName: 'image1', fileName: 'headphones.png', mimeType: 'image/png', url: 'https://storage.fixture.invalid/images/headphones.png' };
  const source = { title: '品牌产品页', url: 'https://brand.fixture.invalid/headphones' };
  const sourceExcerpt = '同款产品完整官方规格摘录。'.repeat(400);
  const productImage = 'https://brand.fixture.invalid/headphones.jpg';
  let mode = 'known-information';
  let prompts = [];
  const warnings = t.mock.method(console, 'warn', () => {});
  const errors = t.mock.method(console, 'error', () => {});
  const { ARK_API_KEY: previousKey, ARK_BASE_URL: previousUrl, DOUBAO_SEARCH_API_KEY: previousSearchKey } = process.env;
  process.env.ARK_API_KEY = 'test-fixture';
  process.env.ARK_BASE_URL = 'https://ark.fixture.invalid/api/v3';
  t.after(() => {
    if (previousKey === undefined) delete process.env.ARK_API_KEY;
    else process.env.ARK_API_KEY = previousKey;
    if (previousUrl === undefined) delete process.env.ARK_BASE_URL;
    else process.env.ARK_BASE_URL = previousUrl;
    if (previousSearchKey === undefined) delete process.env.DOUBAO_SEARCH_API_KEY;
    else process.env.DOUBAO_SEARCH_API_KEY = previousSearchKey;
  });
  t.mock.method(storage, 'isTosPublicObjectUrl', () => true);
  t.mock.method(agent, 'routeAgentSkill', async (_text, _canvas, skills) => {
    const skill = skills.find(({ id }) => id === 'ecommerce-image-set');
    return {
      skill: mode === 'global-search-only' ? { ...skill, webSearchFallback: undefined } : skill,
      tools: mode === 'known-information' ? [] : mode === 'vision-only' ? ['visual-analysis'] : ['web-search'],
    };
  });
  t.mock.method(global, 'fetch', async (input, options) => {
    const request = new Request(input, options);
    const body = await request.json();
    if (request.url === 'https://open.feedcoopapi.com/search_api/global_search') {
      assert.equal(request.headers.get('authorization'), 'Bearer independent-search-key');
      assert.equal(request.method, 'POST');
      assert.deepEqual(body, { SearchType: 'visual', ImageQuery: { Url: reference.url }, DocCount: 8, MaxSnippetLength: 3000 });
      prompts.push('image-search');
      if (mode === 'global-unavailable') return Response.json({ ResponseMetadata: { Error: { Code: 'AccessDenied' } }, Result: null });
      return Response.json({ ResponseMetadata: {}, Result: { ErrorCode: 0, Documents: [
        { Title: source.title, Url: source.url, Snippet: [{ Type: 'text', Text: sourceExcerpt }, { Type: 'image', Image: { ImageUrl: productImage } }] },
        { Title: '相似款', Url: 'https://other.fixture.invalid/headphones', Snippet: [{ Type: 'text', Text: '另一个型号' }] },
      ] } });
    }
    if (request.url === 'https://fixture.invalid/v1/chat/completions') {
      prompts.push('organize');
      const { name } = body.tool_choice.function;
      assert.equal(name, 'select_product_evidence');
      assert.equal(body.tools[0].function.parameters.properties.confirmedCandidateIds.maxItems, 2);
      assert.equal(body.tools[0].function.parameters.properties.candidateIds.maxItems, 4);
      assert.ok(body.messages.at(-1).content.includes(sourceExcerpt));
      assert.ok(body.messages.at(-1).content.includes('另一个型号'));
      const needsVision = mode !== 'global-ready';
      const preservesConfirmedSource = ['global-ready', 'global-review-failed'].includes(mode);
      const args = {
        needsVision,
        confirmedCandidateIds: preservesConfirmedSource ? [1] : [],
        candidateIds: !needsVision ? [] : preservesConfirmedSource ? [2] : [1, 2],
      };
      const event = (delta, finish_reason) => `data: ${JSON.stringify({ id: 'organize', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, null)
        + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    }
    assert.equal(request.url, 'https://ark.fixture.invalid/api/v3/responses');
    assert.equal(request.headers.get('authorization'), 'Bearer test-fixture');
    const text = body.input[0].content[0].text;
    if (body.text?.format?.type === 'json_object') {
      assert.equal(body.tools, undefined);
      assert.match(text, /matchedCandidateIds/);
      assert.ok(text.includes('另一个型号'));
      assert.deepEqual(body.input[0].content.filter(({ type }) => type === 'input_image').map(({ image_url }) => image_url),
        mode === 'global-review-failed' ? [reference.url] : [reference.url, productImage]);
      prompts.push('review');
      if (mode === 'global-review-failed') return Response.json({ error: { message: 'Fixture review unavailable' } }, { status: 503 });
      return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text',
        text: JSON.stringify({ analysis: '浅色头戴式耳机外观', matchedCandidateIds: mode === 'global-no-match' ? [] : [1] }),
      }] }] });
    }
    prompts.push('vision');
    assert.equal(body.tools, undefined);
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text',
      text: '浅色头戴式耳机外观',
    }] }] });
  });
  t.mock.method(agent, 'getAgentGraph', async () => ({ async *stream({ messages }) {
    prompts.push('plan');
    const usesGlobal = mode.startsWith('global-');
    const hasVerifiedEvidence = ['global-ready', 'global-review', 'global-review-failed', 'global-invented'].includes(mode);
    const plannerContext = messages[0].content;
    assert.equal(plannerContext.includes(source.url), hasVerifiedEvidence);
    assert.equal(plannerContext.includes(sourceExcerpt), hasVerifiedEvidence);
    assert.ok(!plannerContext.includes('另一个型号'));
    assert.ok(!plannerContext.includes(productImage));
    assert.equal(plannerContext.includes('浅色头戴式耳机外观'), !['known-information', 'global-ready', 'global-search-only', 'global-review-failed'].includes(mode));
    if (mode === 'global-review-failed') {
      assert.ok(plannerContext.includes('"productResearchStatus":"verification-unavailable"'));
      assert.ok(plannerContext.includes('"visualAnalysisFailed":true'));
    }
    if (usesGlobal && !hasVerifiedEvidence) {
      const status = ['global-no-match', 'global-search-only'].includes(mode) ? 'no-sources' : 'unavailable';
      assert.ok(plannerContext.includes(`"productResearchStatus":"${status}"`));
    }
    const args = { kind: 'image_set_proposal', message: mode === 'global-ready' ? 'null' : null, plan: { title: '耳机套图', summary: '耳机电商展示', globalStyle: '自然光',
      ...(usesGlobal && mode !== 'global-no-match'
        ? { productSourceUrls: mode === 'global-invented' ? ['https://invented.fixture.invalid'] : hasVerifiedEvidence ? [source.url] : [] }
        : {}),
      productInfo: [{ label: '商品名称', values: ['浅色头戴式耳机'] }],
      items: [{ slot: '白底图', direction: '展示外观', title: '白底图', prompt: '以 @image1 为商品参考',
        referenceNames: ['image1'], model: 'doubao-seedream-4-0-20260415', aspectRatio: '1:1', size: '2K' }],
    } };
    yield { assistant: { messages: [{ tool_calls: [{ name: 'submit_agent_response', args }], content: '', response_metadata: { finish_reason: 'tool_calls' } }] } };
  } }));
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const expectedCalls = {
    'known-information': [], 'vision-only': ['vision'], 'global-no-key': ['vision'],
    'global-ready': ['image-search', 'organize'], 'global-search-only': ['image-search', 'organize'],
    'global-review': ['image-search', 'organize', 'review'], 'global-review-failed': ['image-search', 'organize', 'review'],
    'global-no-match': ['image-search', 'organize', 'review'], 'global-unavailable': ['image-search', 'vision'],
    'global-invented': ['image-search', 'organize', 'review'],
  };
  for (mode of Object.keys(expectedCalls)) {
    if (mode === 'global-no-key') delete process.env.DOUBAO_SEARCH_API_KEY;
    else process.env.DOUBAO_SEARCH_API_KEY = 'independent-search-key';
    assert.equal(Boolean(process.env.DOUBAO_SEARCH_API_KEY), mode !== 'global-no-key', `search key setup for ${mode}`);
    prompts = [];
    const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
      chatModel: 'configured',
      messages: [{ role: 'user', content: '用 @image1 做电商套图' }],
      canvas: { images: [{ referenceName: 'image1', fileName: reference.fileName }], visualAssets: [reference] },
    }) }));
    const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
    assert.deepEqual(prompts, [...expectedCalls[mode], 'plan']);
    assert.deepEqual(frames.flatMap(({ stage }) => stage ? [stage] : []), mode.startsWith('global-')
      ? ['research', ...(['global-ready', 'global-search-only'].includes(mode) ? [] : ['vision']), 'planning']
      : mode === 'known-information' ? ['planning'] : ['vision', 'planning']);
    if (mode === 'global-invented') {
      assert.deepEqual(frames.map(({ type }) => type), ['skill', 'progress', 'progress', 'error']);
      continue;
    }
    const frame = frames.find(({ type }) => type === 'proposal');
    assert.ok(frame, JSON.stringify({ mode, frames, prompts, warnings: warnings.mock.calls.map(({ arguments: args }) => args), errors: errors.mock.calls.map(({ arguments: args }) => args) }));
    const { proposal } = frame;
    assert.deepEqual(proposal.productSources, ['global-ready', 'global-review', 'global-review-failed'].includes(mode)
      ? [{ ...source, referenceNames: ['image1'] }] : undefined);
    assert.deepEqual(proposal.productEvidence, ['global-ready', 'global-review', 'global-review-failed'].includes(mode)
      ? [{ ...source, excerpt: sourceExcerpt, referenceNames: ['image1'] }] : undefined);
  }
});

test('searches and archives each referenced product under its own image alias', async (t) => {
  configureModel(t);
  const load = createLoader();
  const agent = load(path.join(root, 'src/lib/agent.ts'));
  const search = load(path.join(root, 'src/lib/doubao-search.ts'));
  const storage = load(path.join(root, 'src/lib/tos-storage.ts'));
  const sources = [
    { title: '甲商品官方页', url: 'https://brand.fixture.invalid/a', excerpt: '甲商品重量为 120 克。' },
    { title: '乙商品官方页', url: 'https://brand.fixture.invalid/b', excerpt: '乙商品高度为 24 厘米。' },
  ];
  const referenceNames = ['image1', 'image2'];
  const assets = referenceNames.map((referenceName, index) => ({
    referenceName, fileName: `product-${index + 1}.png`, mimeType: 'image/png',
    url: `https://storage.fixture.invalid/${referenceName}.png`,
  }));
  const searched = [];
  const previousSearchKey = process.env.DOUBAO_SEARCH_API_KEY;
  process.env.DOUBAO_SEARCH_API_KEY = 'fixture-search-key';
  t.after(() => {
    if (previousSearchKey === undefined) delete process.env.DOUBAO_SEARCH_API_KEY;
    else process.env.DOUBAO_SEARCH_API_KEY = previousSearchKey;
  });
  t.mock.method(storage, 'isTosPublicObjectUrl', () => true);
  t.mock.method(agent, 'routeAgentSkill', async (_text, _canvas, skills) => ({
    skill: skills.find(({ id }) => id === 'ecommerce-image-set'), tools: ['web-search'],
  }));
  t.mock.method(search, 'searchImageWithDoubao', async (url) => {
    searched.push(url);
    const index = referenceNames.findIndex((name) => url.includes(name));
    return [sources[index]];
  });
  t.mock.method(agent, 'organizeImageSearchCandidates', async (candidates) => ({
    confirmed: candidates, candidates: [], needsVision: false,
  }));
  let graphContext;
  t.mock.method(agent, 'getAgentGraph', async (context) => {
    graphContext = context;
    return { async *stream() {
      const item = (referenceName, index) => ({ slot: '卖点图', direction: '展示已确认的数据', title: `商品${index + 1}卖点图`,
        prompt: `将 @${referenceName} 的已确认数据排版展示。`, referenceNames: [referenceName], model: 'gpt-image-2', aspectRatio: '1:1', size: '2K' });
      yield { assistant: { messages: [{ tool_calls: [{ name: 'submit_agent_response', args: {
        kind: 'image_set_workflow', message: null,
        plan: { title: '两款商品卖点图', summary: '分别呈现各自已确认的商品数据。', globalStyle: '简洁商业摄影',
          productInfo: [
            { label: '重量', values: ['120 克'], referenceNames: ['image1'] },
            { label: '高度', values: ['24 厘米'], referenceNames: ['image2'] },
          ],
          productSourceUrls: sources.map(({ url }) => url),
          items: referenceNames.map(item),
        },
      } }], content: '', response_metadata: { finish_reason: 'tool_calls' } }] } };
    } };
  });
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
    messages: [{ role: 'user', content: '@image1 @image2 分别做一张数据卖点图' }],
    canvas: { images: assets.map(({ referenceName, fileName }) => ({ referenceName, fileName })),
      visualAssets: assets.map((asset) => ({ ...asset, selected: false })) },
  }) }));
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(searched, assets.map(({ url }) => url));
  assert.deepEqual(graphContext.productSearchResults.map(({ referenceNames, excerpt }) => ({ referenceNames, excerpt })),
    sources.map(({ excerpt }, index) => ({ referenceNames: [referenceNames[index]], excerpt })));
  assert.deepEqual(frames.find(({ type }) => type === 'image_set_workflow').proposal.items.map(({ plan }) => plan.referenceNames), [
    ['image1'], ['image2'],
  ]);
  assert.deepEqual(frames.find(({ type }) => type === 'image_set_workflow').proposal.productInfo.map(({ referenceNames }) => referenceNames), [
    ['image1'], ['image2'],
  ]);
});

test('a later ecommerce image reuses the full product profile and original web excerpts', async (t) => {
  configureModel(t);
  const load = createLoader();
  const agent = load(path.join(root, 'src/lib/agent.ts'));
  const excerpt = 'Apple 商品页完整产品摘录'.repeat(700);
  const source = { title: 'Apple 产品页面', url: 'https://brand.fixture.invalid/macbook-air' };
  let routingInput;
  t.mock.method(agent, 'routeAgentSkill', async (_text, canvasSummary, skills, _signal, continuations) => {
    routingInput = { canvasSummary, continuations };
    assert.ok(continuations.includes('product'));
    return { continuation: 'product', tools: [] };
  });
  const productInfo = [
    { label: '商品名称', values: ['MacBook Air'] },
    { label: '类目', values: ['笔记本电脑'] },
    { label: '卖点池', values: ['窄边框全面屏', '全尺寸键盘', '长续航'] },
    { label: '服务人群', values: ['需要移动办公的用户'] },
    { label: '使用场景', values: ['日常办公'] },
    { label: '使用风格', values: ['清爽克制'] },
  ];
  t.mock.method(agent, 'getAgentGraph', async (_context, _models, _video, skill) => {
    assert.equal(skill.id, 'ecommerce-image-set');
    return { async *stream({ messages }) {
      const planningContext = messages[0].content;
      assert.match(planningContext, /MacBook Air/);
      assert.match(planningContext, /窄边框全面屏/);
      assert.match(planningContext, /清爽克制/);
      assert.match(planningContext, /简洁商业摄影/);
      assert.ok(planningContext.includes(excerpt), 'the full previously retrieved web excerpt reaches the planner');
      assert.match(planningContext, /Apple 产品页面/);
      const item = { slot: '场景图', direction: '展示程序员工位', title: 'MacBook Air 程序员工位场景图',
        prompt: '以 @image4 为商品参考，在程序员工位场景中展示 MacBook Air 的窄边框全面屏与全尺寸键盘。',
        referenceNames: ['image4'], model: 'gpt-image-2', aspectRatio: '4:3', size: '2K' };
      yield { assistant: { messages: [{ tool_calls: [{ name: 'submit_agent_response', args: {
        kind: 'image_set_proposal', message: null,
        plan: { title: item.title, summary: '沿用已确认的 MacBook Air 商品资料，规划一张程序员工位场景图。',
          productInfo: [], updatedProductFields: [], globalStyle: '自然办公场景',
          items: [item] },
      } }], content: '', response_metadata: { finish_reason: 'tool_calls' } }] } };
    } };
  });
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
    messages: [{ role: 'user', content: '@image4 再生成一张程序员工位场景图' }],
    canvas: {
      images: [{ referenceName: 'image4', fileName: 'macbook.png' }],
      previousProductProfiles: [{
        skillId: 'ecommerce-image-set', referenceNames: ['image4'], productInfo, globalStyle: '简洁商业摄影',
        productSources: [source], productEvidence: [{ ...source, excerpt }],
      }],
    },
  }) }));
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  const proposal = frames.find(({ type }) => type === 'proposal')?.proposal;
  assert.equal(frames[0].id, 'ecommerce-image-set');
  assert.deepEqual(frames.flatMap(({ stage }) => stage ? [stage] : []), ['planning']);
  assert.deepEqual(proposal.productInfo, productInfo);
  assert.deepEqual(proposal.productSources, [source]);
  assert.deepEqual(proposal.productEvidence, [{ ...source, excerpt }]);
  assert.deepEqual(proposal.items[0].plan.referenceNames, ['image4']);
  assert.equal(routingInput.canvasSummary.matchingProductProfiles.length, 1);
  assert.equal(routingInput.canvasSummary.matchingProductProfiles[0].globalStyle, '简洁商业摄影');
  assert.equal(routingInput.canvasSummary.matchingProductProfiles[0].excerpts[0].excerpt, excerpt);
});

test('pending ecommerce plan edits retain the original product information and web archive', async (t) => {
  configureModel(t);
  const load = createLoader();
  const agent = load(path.join(root, 'src/lib/agent.ts'));
  const excerpt = 'MacBook 官方规格、硬件功能与兼容性'.repeat(500);
  const source = { title: 'Apple 官方产品页', url: 'https://brand.fixture.invalid/macbook-air' };
  const info = [
    { label: '商品名称', values: ['MacBook Air'] },
    { label: '类目', values: ['笔记本电脑'] },
    { label: '卖点池', values: ['窄边框全面屏', '全尺寸键盘', '长续航'] },
  ];
  t.mock.method(agent, 'routeAgentSkill', async (_text, _summary, _skills, _signal, continuations) => {
    assert.ok(continuations.includes('proposal'));
    return { continuation: 'proposal', tools: [] };
  });
  t.mock.method(agent, 'getAgentGraph', async (context) => {
    assert.equal(context.productProfile.productEvidence[0].excerpt, excerpt);
    return { async *stream() {
      const item = { slot: '场景图', direction: '展示程序员工位', title: 'MacBook Air 场景图',
        prompt: '以 @image4 展示 MacBook Air 在程序员工位中的窄边框屏幕和键盘。', referenceNames: ['image4'],
        model: 'gpt-image-2', aspectRatio: '4:3', size: '2K' };
      yield { assistant: { messages: [{ tool_calls: [{ name: 'submit_agent_response', args: {
        kind: 'image_set_proposal', message: null,
        plan: { title: 'MacBook Air 场景图', summary: '新增程序员工位场景图', productInfo: [], updatedProductFields: [],
          globalStyle: '自然办公场景', items: [item] },
      } }], content: '', response_metadata: { finish_reason: 'tool_calls' } }] } };
    } };
  });
  const pendingProposal = { id: 'pending-product', skillId: 'ecommerce-image-set', title: 'MacBook Air 白底图',
    summary: '白底图待确认', globalStyle: '纯白', status: 'awaiting_confirmation',
    productInfo: info, productSources: [source], productEvidence: [{ ...source, excerpt }],
    productReferenceKeys: ['https://storage.fixture.invalid/macbook.png'],
    items: [{ id: 'white', slot: '白底图', direction: '展示外观',
      plan: { title: 'MacBook Air 白底主图', summary: '白底展示', prompt: '以 @image4 展示 MacBook Air。',
        referenceNames: ['image4'], model: 'gpt-image-2', aspectRatio: '1:1', size: '2K', count: 1 } }],
  };
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
    messages: [
      { role: 'user', content: '@image4 先做一张 MacBook Air 白底图' },
      { role: 'assistant', content: '白底方案已整理' },
      { role: 'user', content: '再增加一张程序员工位场景图' },
    ],
    canvas: { images: [{ referenceName: 'image4', fileName: 'macbook.png' }], pendingProposal },
  }) }));
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  const proposal = frames.find(({ type }) => type === 'proposal')?.proposal;
  assert.equal(frames[0].continuation, 'proposal');
  assert.deepEqual(proposal.productInfo, info);
  assert.deepEqual(proposal.productSources, [source]);
  assert.deepEqual(proposal.productEvidence, [{ ...source, excerpt }]);
});

test('routing timeouts try the general planner and provider timeouts still return a visible error', async (t) => {
  const load = createLoader();
  const agent = load(path.join(root, 'src/lib/agent.ts'));
  let routingFails = true;
  t.mock.method(console, 'error', () => {});
  t.mock.method(AbortSignal, 'timeout', () => assert.fail('the Agent must not impose a request deadline'));
  t.mock.method(agent, 'routeAgentSkill', async (_text, _canvas, _skills, signal) => {
    assert.equal(signal.aborted, false);
    if (routingFails) throw Object.assign(new Error('Fixture gateway timeout'), { status: 504 });
  });
  t.mock.method(agent, 'getAgentGraph', async () => ({ stream: async (_input, { signal }) => {
    assert.equal(signal.aborted, false);
    throw new DOMException('Fixture model timeout', 'TimeoutError');
  } }));
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const request = () => new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
    messages: [{ role: 'user', content: '生成一张日出风景图' }],
  }) });

  const routing = await POST(request());
  assert.equal(routing.status, 200);
  const routingFrames = (await routing.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(routingFrames.map(({ type }) => type), ['progress', 'error']);
  assert.match(routingFrames.at(-1).error, /对话模型请求超时/);

  routingFails = false;
  const planning = await POST(request());
  assert.equal(planning.status, 200);
  const frames = (await planning.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map(({ type }) => type), ['error']);
  assert.match(frames[0].error, /对话模型请求超时/);
});

test('compatible DeepSeek adapter still forces and validates the schema when native strict is disabled', async (t) => {
  configureModel(t, 'deepseek', 'false');
  let body;
  t.mock.method(global, 'fetch', async (input, options) => {
    assert.equal(input instanceof Request ? input.url : String(input), 'https://fixture.invalid/v1/chat/completions');
    const requestBody = JSON.parse(options?.body ?? await input.text());
    const routeResponse = generalSkillRouteResponse(requestBody);
    if (routeResponse) return routeResponse;
    body = requestBody;
    const args = { kind: 'clarification', message: '请选择需要引用的图片。', plan: null };
    const event = (delta, finish_reason) => `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: 'submit_agent_response', arguments: JSON.stringify(args) } }] }, null) + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const { POST } = createLoader()(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: '怎么上传图片？' }] }) }));
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames, [{ type: 'token', token: '请选择需要引用的图片。' }, { type: 'done' }]);
  assert.equal(body.tools[0].function.strict, undefined);
  assert.equal(body.tools[0].function.parameters.additionalProperties, false);
  assert.equal(body.tool_choice.function.name, 'submit_agent_response');
  assert.deepEqual(body.thinking, { type: 'disabled' });
});

test('DeepSeek through the OpenAI-compatible endpoint can plan the cat edit without explicit size or quality', async (t) => {
  configureModel(t, 'openai', 'false', 'https://api.deepseek.com');
  const text = '@images 给这个猫咪加一双墨镜，然后猫咪邪魅一笑；';
  const plan = { title: '猫咪戴墨镜', summary: '连接猫咪素材并设置默认 2K、16:9，提交后自动生成。', prompt: text, referenceNames: ['images'], aspectRatio: '16:9', size: '2K', model: 'gpt-image-2', count: 1 };
  let rejectParameters = false;
  let calls = 0;
  t.mock.method(console, 'error', () => {});
  t.mock.method(global, 'fetch', async (input, options) => {
    assert.equal(input instanceof Request ? input.url : String(input), 'https://api.deepseek.com/chat/completions');
    const body = JSON.parse(options?.body ?? await input.text());
    const routeResponse = generalSkillRouteResponse(body);
    if (routeResponse) return routeResponse;
    calls++;
    // Reproduce the provider's real 400 unless the compatibility setting is present.
    if (rejectParameters || body.thinking?.type !== 'disabled') {
      return Response.json({ error: { message: 'Thinking mode does not support this tool_choice', type: 'invalid_request_error' } }, { status: 400 });
    }
    assert.equal(body.tool_choice.function.name, 'submit_agent_response');
    assert.equal(body.tools[0].function.parameters.additionalProperties, false);
    const args = { kind: 'image_workflow', message: null, plan };
    const event = (delta, finish_reason) => `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: 'submit_agent_response', arguments: JSON.stringify(args) } }] }, null) + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const { POST } = createLoader()(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const request = () => new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: text }], canvas: { images: [{ referenceName: 'images', fileName: 'cat.png' }] } }) });
  const response = await POST(request());
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map((frame) => frame.type), ['token', 'workflow', 'done']);
  assert.deepEqual(frames[1].plan, plan);
  assert.equal(calls, 1);

  rejectParameters = true;
  const failure = await POST(request());
  const errors = (await failure.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(errors.map((frame) => frame.type), ['error']);
  assert.match(errors[0].error, /不接受当前模型调用参数/);
  assert.doesNotMatch(errors[0].error, /未通过.*校验|Thinking|fixture-only-key/);
  assert.equal(calls, 2);
});

test('general Agent planning can discover depth capture without generation settings or a skill', async (t) => {
  configureModel(t);
  const videoSettings = { VIDEO_PROVIDER: 'xcmapi', VIDEO_MODEL: 'minimax-h3', VIDEO_BASE_URL: 'https://video-fixture.invalid', VIDEO_API_KEY: 'fixture-video-key' };
  const previous = Object.fromEntries(Object.keys(videoSettings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, videoSettings);
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });

  const load = createLoader();
  const agent = load(path.join(root, 'src/lib/agent.ts'));
  const { createAgentResponseSchema } = load(path.join(root, 'src/features/agent/responses.ts'));
  t.mock.method(agent, 'routeAgentSkill', async () => undefined);
  t.mock.method(agent, 'getAgentGraph', async (context, models, videoModel, skill) => {
    assert.equal(skill, undefined);
    assert.equal(context.generationEnabled, false);
    assert.equal(context.generation, undefined);
    const schema = createAgentResponseSchema(context, models, videoModel, skill);
    assert.ok(schema.properties.kind.enum.includes('storyboard_workflow'));
    assert.ok(schema.properties.kind.enum.includes('motion_capture_workflow'));
    assert.ok(!schema.properties.kind.enum.includes('image_workflow'));
    assert.ok(!schema.properties.kind.enum.includes('video_workflow'));
    return { async *stream() {
      yield { assistant: { messages: [{ tool_calls: [{ name: 'submit_agent_response', args: {
        kind: 'motion_capture_workflow', message: null, plan: {
          kind: 'motion-capture', title: '深度捕捉 video1', summary: '对素材video1进行深度捕捉，使用 @video1 的原始音频。',
          sourceVideoName: 'video1', quality: 'medium', contrast: 1, invert: false,
        },
      } }], content: '', response_metadata: { finish_reason: 'tool_calls' } }] } };
    } };
  });

  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
    messages: [{ role: 'user', content: '对 @video1 做深度捕捉' }],
    canvas: { images: [{ referenceName: 'image1', fileName: 'grid.png' }], videos: [{ referenceName: 'video1', fileName: 'dance.mp4', durationSeconds: 8 }] },
    generationReady: false,
  }) }));
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map(({ type }) => type), ['token', 'workflow', 'done']);
  assert.equal(frames[1].plan.kind, 'motion-capture');
  assert.equal(frames[1].plan.title, '深度捕捉 · dance.mp4');
  assert.equal(frames[1].plan.sourceVideoName, 'video1');
  assert.equal(frames[0].token, '对素材dance.mp4进行深度捕捉，使用 dance.mp4 的原始音频。');
  assert.equal(frames[1].plan.summary, frames[0].token);
});

test('video planner route validates the video schema, includes model defaults, and never calls video generation', async (t) => {
  configureModel(t);
  const videoSettings = { VIDEO_PROVIDER: 'xcmapi', VIDEO_MODEL: 'minimax-h3', VIDEO_BASE_URL: 'https://video-fixture.invalid', VIDEO_API_KEY: 'fixture-video-key' };
  const previous = Object.fromEntries(Object.keys(videoSettings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, videoSettings);
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const plan = { kind: 'video', title: '动作复刻', summary: '连接参考视频，提交后自动执行深度捕捉和视频生成。', prompt: '保留 @video1 的人物动作，人物改为白衣女孩，背景为海边。', referenceNames: ['video1'], useDepth: true, sourceVideoName: 'video1', model: 'minimax-h3', resolution: '768p', aspectRatio: '16:9', duration: 15 };
  const calls = [];
  t.mock.method(global, 'fetch', async (input, options) => {
    const url = input instanceof Request ? input.url : String(input);
    assert.equal(url, 'https://fixture.invalid/v1/chat/completions');
    const body = JSON.parse(options?.body ?? await input.text());
    let routeResponse = null;
    if (body.tool_choice?.function?.name === 'select_agent_skill') {
      const routingSchema = body.tools[0].function.parameters;
      assert.ok(routingSchema.properties.skillId.enum.includes('video-antianalytic'));
      assert.ok(routingSchema.properties.toolIds.items.enum.includes('motion-capture'));
      routeResponse = modelToolResponse('select_agent_skill', {
        skillId: 'video-antianalytic', toolIds: ['motion-capture'], confidence: 1, reason: '替换角色并保留参考动作',
      });
    }
    if (routeResponse) return routeResponse;
    calls.push(body);
    assert.ok(body.tools[0].function.parameters.properties.kind.enum.includes('video_workflow'));
    const videoSchema = body.tools[0].function.parameters.properties.plan.anyOf.find((schema) => schema.properties?.kind?.enum?.includes('video'));
    assert.deepEqual(videoSchema.properties.resolution.enum, ['768p']);
    assert.deepEqual(videoSchema.properties.referenceNames.items.enum, ['video1']);
    assert.deepEqual(videoSchema.properties.useDepth.enum, [true]);
    const system = body.messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n');
    assert.match(system, /人物和背景也可以仅用文字描述/);
    assert.match(system, /defaultDuration/);
    assert.match(system, /深度捕捉/);
    const args = { kind: 'video_workflow', message: null, plan };
    const event = (delta, finish_reason) => `data: ${JSON.stringify({ id: 'fixture-video-plan', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: 'submit_agent_response', arguments: JSON.stringify(args) } }] }, null) + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const { POST } = createLoader()(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: '复刻 @video1 的人物动作，人物改为白衣女孩，背景为海边。' }], canvas: { images: [], videos: [{ referenceName: 'video1', fileName: 'dance.mp4', durationSeconds: 8 }] } }) }));
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map((frame) => frame.type), ['skill', 'token', 'workflow', 'done']);
  assert.equal(frames[0].id, 'video-antianalytic');
  assert.deepEqual(frames[2].plan, plan);
  assert.equal(frames[2].videoProvider, 'xcmapi');
  assert.equal(calls.length, 1);
});

test('panel settings override display specifications and leave count and duration to the plan', async (t) => {
  configureModel(t);
  const videoEnvironment = { VIDEO_PROVIDER: 'xcmapi', VIDEO_MODEL: 'minimax-h3', VIDEO_BASE_URL: 'https://video-fixture.invalid', VIDEO_API_KEY: 'fixture-video-key' };
  const previous = Object.fromEntries(Object.keys(videoEnvironment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, videoEnvironment);
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  t.mock.method(console, 'error', () => {});
  const imageSelection = { kind: 'image', model: 'gpt-image-2', aspectRatio: '9:16', size: '2K' };
  const videoSelection = { kind: 'video', model: 'minimax-h3', aspectRatio: '9:16', resolution: '768p' };
  const imagePlan = { title: '海边小狗', summary: '准备图片流程并自动生成。', prompt: '海边的小狗，真实质感。', referenceNames: [], model: 'wrong-model-from-text', aspectRatio: '100:1', size: '8K', count: 3 };
  const videoPlan = { kind: 'video', title: '海边小狗', summary: '准备视频流程并自动生成。', prompt: '小狗在海边奔跑。', referenceNames: [], model: 'wrong-model-from-text', aspectRatio: '100:1', resolution: '8K', duration: 8, useDepth: false, sourceVideoName: null };
  let envelope = { kind: 'image_workflow', message: null, plan: imagePlan };
  const requests = [];
  t.mock.method(global, 'fetch', async (input, options) => {
    assert.equal(input instanceof Request ? input.url : String(input), 'https://fixture.invalid/v1/chat/completions', 'planning never calls image, video or depth generation');
    const body = JSON.parse(options?.body ?? await input.text());
    const routeResponse = generalSkillRouteResponse(body);
    if (routeResponse) return routeResponse;
    requests.push(body);
    const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture-panel-plan', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: 'submit_agent_response', arguments: JSON.stringify(envelope) } }] }) + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const load = createLoader();
  const { POST } = load(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const { buildAgentImageWorkflow, buildAgentVideoWorkflow } = load(path.join(root, 'src/features/agent/workflows.ts'));
  const post = (generation, canvas = { images: [] }) => POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: generation?.kind === 'video' ? '生成8秒视频，小狗在海边。' : '生成3张8K、100:1的图片，小狗在海边。' }], canvas, generation }) }));
  const frames = async (response) => (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  const imageFrames = await frames(await post(imageSelection));
  assert.deepEqual(imageFrames.map((frame) => frame.type), ['token', 'workflow', 'done']);
  const { kind: imageKind, ...imageSpecifications } = imageSelection;
  assert.deepEqual(imageFrames[1].plan, { ...imagePlan, ...imageSpecifications });
  const imageBuilt = buildAgentImageWorkflow(imageFrames[1].plan, [], [], [], 1);
  assert.equal(imageBuilt.task.status, 'ready');
  assert.deepEqual(imageBuilt.nodes[0].data.imageConfig, { prompt: imagePlan.prompt, ...imageSpecifications, count: 3 });
  const imageSchema = requests.at(-1).tools[0].function.parameters;
  assert.deepEqual(imageSchema.properties.kind.enum, ['reply', 'clarification', 'image_workflow']);
  for (const key of ['model', 'aspectRatio', 'size']) assert.deepEqual(imageSchema.properties.plan.anyOf[0].properties[key].enum, [imageSelection[key]]);
  assert.equal(imageSchema.properties.plan.anyOf[0].properties.count.enum, undefined);
  assert.equal((await frames(await post({ ...imageSelection, count: 8 })))[1].plan.count, 3);
  assert.ok(requests.at(-1).messages.some((message) => message.role === 'system' && message.content.includes('"generation":') && !message.content.includes('"count":')));

  envelope = { kind: 'video_workflow', message: null, plan: videoPlan };
  const videoFrames = await frames(await post(videoSelection));
  assert.deepEqual(videoFrames.map((frame) => frame.type), ['token', 'workflow', 'done']);
  const { kind: videoKind, ...videoSpecifications } = videoSelection;
  assert.deepEqual(videoFrames[1].plan, { ...videoPlan, ...videoSpecifications });
  const videoBuilt = buildAgentVideoWorkflow(videoFrames[1].plan, [], [], [], 1);
  assert.equal(videoBuilt.task.status, 'ready');
  assert.deepEqual(videoBuilt.nodes[0].data.videoConfig, { provider: 'xcmapi', ...videoSpecifications, duration: 8 });
  const videoSchema = requests.at(-1).tools[0].function.parameters;
  assert.deepEqual(videoSchema.properties.kind.enum, ['reply', 'clarification', 'video_workflow']);
  for (const key of ['model', 'aspectRatio', 'resolution']) assert.deepEqual(videoSchema.properties.plan.anyOf[0].properties[key].enum, [videoSelection[key]]);
  assert.equal(videoSchema.properties.plan.anyOf[0].properties.duration.enum, undefined);
  assert.equal((await frames(await post({ ...videoSelection, duration: 12 })))[1].plan.duration, 8);
  envelope.plan = { ...videoPlan, duration: 100 };
  assert.deepEqual((await frames(await post(videoSelection))).map(({ type }) => type), ['error']);

  envelope = { kind: 'image_workflow', message: null, plan: imagePlan };
  assert.deepEqual((await frames(await post(videoSelection))).map((frame) => frame.type), ['error'], 'output type also follows the selected tab');
  envelope.plan = { ...imagePlan, execute: true };
  assert.deepEqual((await frames(await post(imageSelection))).map((frame) => frame.type), ['error'], 'trusted settings never allow extra model fields');
  envelope.plan = { ...imagePlan, prompt: '@missing 小狗', referenceNames: ['missing'] };
  assert.deepEqual((await frames(await post(imageSelection))).map((frame) => frame.type), ['error'], 'references remain fully validated');
  envelope.plan = { ...imagePlan, count: 100 };
  assert.deepEqual((await frames(await post(imageSelection))).map(({ type }) => type), ['error']);
  const calls = requests.length;
  for (const invalid of [{ ...imageSelection, size: '8K' }, { ...imageSelection, model: 'unknown' }, { ...videoSelection, resolution: '4k' }, { ...videoSelection, model: 'unknown' }, { ...videoSelection, execute: true }, null]) {
    assert.equal((await post(invalid)).status, 400);
  }
  assert.equal(requests.length, calls, 'invalid selections fail before calling the planner');
});

test('saved specifications retain each tab and discard legacy count and duration', () => {
  const { defaultAgentGenerationSettings, getAgentGenerationSelection, normalizeAgentGenerationSettings, parseAgentGenerationSelection } = createLoader()(path.join(root, 'src/features/agent/generation-settings.ts'));
  const saved = { kind: 'video', image: { model: 'gpt-image-2', aspectRatio: '9:16', size: '4K', count: 3 }, video: { model: 'minimax-h3', aspectRatio: '1:1', resolution: '768p', duration: 10 } };
  const image = { model: 'gpt-image-2', aspectRatio: '9:16', size: '4K', modelMode: 'manual', aspectRatioMode: 'manual', sizeMode: 'manual' };
  const video = { model: 'minimax-h3', aspectRatio: '1:1', resolution: '768p' };
  assert.deepEqual(getAgentGenerationSelection(saved), { kind: 'video', ...video });
  assert.deepEqual(getAgentGenerationSelection({ ...saved, kind: 'image' }), { kind: 'image', ...image });
  assert.deepEqual(normalizeAgentGenerationSettings(saved, ['gpt-image-2'], 'gpt-image-2', 'minimax-h3'), { kind: 'video', image, video });
  const changed = normalizeAgentGenerationSettings({ ...saved, video: { ...saved.video, model: 'old', resolution: '4k', duration: 30 } }, ['gpt-image-2'], 'gpt-image-2', 'minimax-h3');
  assert.deepEqual(changed.image, image);
  assert.deepEqual(changed.video, video);
  assert.deepEqual(defaultAgentGenerationSettings().image, { model: '', aspectRatio: '16:9', size: '2K', modelMode: 'auto', aspectRatioMode: 'auto', sizeMode: 'auto' });
  assert.deepEqual(parseAgentGenerationSelection({ kind: 'image', model: 'gpt-image-2', aspectRatio: '1:1', size: '2K',
    modelMode: 'auto', aspectRatioMode: 'auto', sizeMode: 'auto' }, ['gpt-image-2'], ''), {
    kind: 'image', model: 'gpt-image-2', aspectRatio: '1:1', size: '2K', modelMode: 'auto', aspectRatioMode: 'auto', sizeMode: 'auto',
  });
  assert.equal(parseAgentGenerationSelection({ kind: 'image', model: 'unknown', aspectRatio: '1:1', size: '2K', modelMode: 'auto' },
    ['gpt-image-2'], '', 'gpt-image-2').model, 'gpt-image-2');
});
