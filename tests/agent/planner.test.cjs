const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');
function createLoader() {
  const cache = new Map();
  return function load(file) {
    if (cache.has(file)) return cache.get(file);
    const compiled = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const module = { exports: {} };
    const localRequire = (name) => name.startsWith('@/') ? load(path.join(root, 'src', `${name.slice(2)}.ts`))
      : name.startsWith('.') ? load(path.resolve(path.dirname(file), `${name}.ts`)) : require(name);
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

function generalSkillRouteResponse(body) {
  if (body.tool_choice?.function?.name !== 'select_agent_skill') return null;
  const args = { skillId: 'general', toolIds: [], confidence: 1, reason: '没有适用的专用技能' };
  const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture-skill-route', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'route-call', type: 'function', function: { name: 'select_agent_skill', arguments: JSON.stringify(args) } }] })
    + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}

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

test('ecommerce intent routes to the set skill and returns a proposal without a generation workflow', async (t) => {
  configureModel(t);
  let routeError;
  t.mock.method(console, 'error', (...args) => { routeError = args; });
  const requests = [];
  const proposal = {
    kind: 'image_set_proposal', message: null,
    plan: { title: '耳机详情图', summary: '使用技能：电商套图设计 先确认两张图位方案。',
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
    messages: [{ role: 'user', content: '请给 @image1 这款耳机做两张电商详情图' }],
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
  assert.deepEqual(requests[0].tools[0].function.parameters.required, ['skillId', 'toolIds', 'confidence', 'reason']);
  assert.deepEqual(requests[0].tools[0].function.parameters.properties.toolIds.items.enum, ['visual-analysis']);
  assert.ok(requests[0].messages[0].content.includes('画布没有描述商品可见特征的文本节点时'));
  assert.ok(requests[1].tools[0].function.parameters.properties.kind.enum.includes('image_set_proposal'));
  assert.ok(requests[1].messages.some((message) => message.role === 'system' && message.content.includes('电商套图设计')));
  assert.ok(!frames.some((frame) => frame.type === 'workflow'));
});

test('an explicit reply confirms the pending suite proposal and returns a generation action', async (t) => {
  configureModel(t);
  let routeError;
  t.mock.method(console, 'error', (...args) => { routeError = args; });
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
  let requestBody;
  t.mock.method(global, 'fetch', async (input, options) => {
    requestBody = JSON.parse(options?.body ?? await input.text());
    const args = { kind: 'image_set_confirmation', message: null, plan: { proposalId: pendingProposal.id } };
    const name = requestBody.tool_choice.function.name;
    assert.equal(name, 'submit_agent_response');
    const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture-suite-confirm', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
      + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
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
  assert.deepEqual(frames.map((frame) => frame.type), ['skill', 'image_set_confirmation', 'done'], JSON.stringify({ frames, routeError }));
  assert.equal(frames[1].proposalId, pendingProposal.id);
  assert.equal(requestBody.tool_choice.function.name, 'submit_agent_response');
  assert.ok(requestBody.tools[0].function.parameters.properties.kind.enum.includes('image_set_confirmation'));
  assert.deepEqual(requestBody.tools[0].function.parameters.properties.plan.anyOf.find((schema) => schema.properties?.proposalId)
    .properties.proposalId.enum, [pendingProposal.id]);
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
    requestBody = JSON.parse(options?.body ?? await input.text());
    assert.equal(requestBody.tool_choice.function.name, 'submit_agent_response');
    const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture-suite-edit', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: 'submit_agent_response', arguments: JSON.stringify(updatedProposal) } }] })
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
  assert.deepEqual(frames[2].proposal.productInfo, updatedProposal.plan.productInfo);
  assert.ok(requestBody.messages.some((message) => message.role === 'system' && message.content.includes('pendingProposal')));
  assert.ok(!frames.some((frame) => frame.type === 'token' && frame.token.includes('使用 @ 选择')));
});

test('a single ecommerce image selects the single-image skill and keeps the existing image workflow', async (t) => {
  configureModel(t);
  t.mock.method(console, 'error', () => {});
  const plan = { title: '耳机白底主图', summary: '按白底主图方式生成一张商品图片。',
    prompt: '以 @image1 为商品参考，纯白背景，耳机完整居中展示。', referenceNames: ['image1'],
    aspectRatio: '1:1', size: '2K', model: 'gpt-image-2', count: 1 };
  t.mock.method(global, 'fetch', async (input, options) => {
    const body = JSON.parse(options?.body ?? await input.text());
    const toolName = body.tool_choice.function.name;
    const args = toolName === 'select_agent_skill'
      ? { skillId: 'ecommerce-single-image', toolIds: [], confidence: 0.96, reason: '用户明确要求白底主图' }
      : { kind: 'image_workflow', message: null, plan };
    const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture-ecommerce-single', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: toolName, arguments: JSON.stringify(args) } }] })
      + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const { POST } = createLoader()(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({
    messages: [{ role: 'user', content: '给 @image1 做一张能放在商品列表里的封面' }],
    canvas: { images: [{ referenceName: 'image1', fileName: 'headphones.png' }], textNodes: [{ title: '商品信息', content: '蓝牙耳机商品，黑色机身，续航30小时。' }] },
  }) }));
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map((frame) => frame.type), ['skill', 'token', 'workflow', 'done']);
  assert.equal(frames[0].id, 'ecommerce-single-image');
  assert.deepEqual(frames[2].plan, plan);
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
    const routeResponse = generalSkillRouteResponse(body);
    if (routeResponse) return routeResponse;
    calls.push(body);
    assert.ok(body.tools[0].function.parameters.properties.kind.enum.includes('video_workflow'));
    const videoSchema = body.tools[0].function.parameters.properties.plan.anyOf.find((schema) => schema.properties?.kind?.enum?.includes('video'));
    assert.deepEqual(videoSchema.properties.resolution.enum, ['768p']);
    assert.deepEqual(videoSchema.properties.referenceNames.items.enum, ['video1']);
    const system = body.messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n');
    assert.match(system, /人物和背景也可以仅用文字描述/);
    assert.match(system, /defaultDuration/);
    const args = { kind: 'video_workflow', message: null, plan };
    const event = (delta, finish_reason) => `data: ${JSON.stringify({ id: 'fixture-video-plan', object: 'chat.completion.chunk', created: 1, model: 'fixture-planner', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(event({ role: 'assistant', tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: 'submit_agent_response', arguments: JSON.stringify(args) } }] }, null) + event({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const { POST } = createLoader()(path.join(root, 'src/app/api/agent/chat/route.ts'));
  const response = await POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: '复刻 @video1 的人物动作，人物改为白衣女孩，背景为海边。' }], canvas: { images: [], videos: [{ referenceName: 'video1', fileName: 'dance.mp4', durationSeconds: 8 }] } }) }));
  const frames = (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  assert.deepEqual(frames.map((frame) => frame.type), ['token', 'workflow', 'done']);
  assert.deepEqual(frames[1].plan, plan);
  assert.equal(frames[1].videoProvider, 'xcmapi');
  assert.equal(calls.length, 1);
});

test('the selected panel specifications override prompt and model values before a workflow is released', async (t) => {
  configureModel(t);
  const videoEnvironment = { VIDEO_PROVIDER: 'xcmapi', VIDEO_MODEL: 'minimax-h3', VIDEO_BASE_URL: 'https://video-fixture.invalid', VIDEO_API_KEY: 'fixture-video-key' };
  const previous = Object.fromEntries(Object.keys(videoEnvironment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, videoEnvironment);
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  t.mock.method(console, 'error', () => {});
  const imageSelection = { kind: 'image', model: 'gpt-image-2', aspectRatio: '9:16', size: '2K', count: 3 };
  const videoSelection = { kind: 'video', model: 'minimax-h3', aspectRatio: '9:16', resolution: '768p', duration: 10 };
  const imagePlan = { title: '海边小狗', summary: '准备图片流程并自动生成。', prompt: '海边的小狗，真实质感。', referenceNames: [], model: 'wrong-model-from-text', aspectRatio: '100:1', size: '8K', count: 100 };
  const videoPlan = { kind: 'video', title: '海边小狗', summary: '准备视频流程并自动生成。', prompt: '小狗在海边奔跑。', referenceNames: [], model: 'wrong-model-from-text', aspectRatio: '100:1', resolution: '8K', duration: 100, useDepth: false, sourceVideoName: null };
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
  const post = (generation, canvas = { images: [] }) => POST(new Request('http://localhost/api/agent/chat', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: '生成100张8K、100:1的图片，视频则100秒，小狗在海边。' }], canvas, generation }) }));
  const frames = async (response) => (await response.text()).trim().split('\n\n').map((frame) => JSON.parse(frame.slice(5)));
  const imageFrames = await frames(await post(imageSelection));
  assert.deepEqual(imageFrames.map((frame) => frame.type), ['token', 'workflow', 'done']);
  const { kind: imageKind, ...imageSpecifications } = imageSelection;
  assert.deepEqual(imageFrames[1].plan, { ...imagePlan, ...imageSpecifications });
  const imageBuilt = buildAgentImageWorkflow(imageFrames[1].plan, [], [], [], 1);
  assert.equal(imageBuilt.task.status, 'ready');
  assert.deepEqual(imageBuilt.nodes[0].data.imageConfig, { prompt: imagePlan.prompt, ...imageSpecifications });
  const imageSchema = requests.at(-1).tools[0].function.parameters;
  assert.deepEqual(imageSchema.properties.kind.enum, ['reply', 'clarification', 'image_workflow']);
  for (const key of ['model', 'aspectRatio', 'size', 'count']) assert.deepEqual(imageSchema.properties.plan.anyOf[0].properties[key].enum, [imageSelection[key]]);
  assert.ok(requests.at(-1).messages.some((message) => message.role === 'system' && message.content.includes('"generation":') && message.content.includes('"count":3')));

  envelope = { kind: 'video_workflow', message: null, plan: videoPlan };
  const videoFrames = await frames(await post(videoSelection));
  assert.deepEqual(videoFrames.map((frame) => frame.type), ['token', 'workflow', 'done']);
  const { kind: videoKind, ...videoSpecifications } = videoSelection;
  assert.deepEqual(videoFrames[1].plan, { ...videoPlan, ...videoSpecifications });
  const videoBuilt = buildAgentVideoWorkflow(videoFrames[1].plan, [], [], [], 1);
  assert.equal(videoBuilt.task.status, 'ready');
  assert.deepEqual(videoBuilt.nodes[0].data.videoConfig, { provider: 'xcmapi', ...videoSpecifications });
  const videoSchema = requests.at(-1).tools[0].function.parameters;
  assert.deepEqual(videoSchema.properties.kind.enum, ['reply', 'clarification', 'video_workflow']);
  for (const key of ['model', 'aspectRatio', 'resolution', 'duration']) assert.deepEqual(videoSchema.properties.plan.anyOf[0].properties[key].enum, [videoSelection[key]]);

  envelope = { kind: 'image_workflow', message: null, plan: imagePlan };
  assert.deepEqual((await frames(await post(videoSelection))).map((frame) => frame.type), ['error'], 'output type also follows the selected tab');
  envelope.plan = { ...imagePlan, execute: true };
  assert.deepEqual((await frames(await post(imageSelection))).map((frame) => frame.type), ['error'], 'trusted settings never allow extra model fields');
  envelope.plan = { ...imagePlan, prompt: '@missing 小狗', referenceNames: ['missing'] };
  assert.deepEqual((await frames(await post(imageSelection))).map((frame) => frame.type), ['error'], 'references remain fully validated');
  const calls = requests.length;
  for (const invalid of [{ ...imageSelection, count: 0 }, { ...imageSelection, count: 2.5 }, { ...imageSelection, size: '8K' }, { ...imageSelection, model: 'unknown' }, { ...videoSelection, duration: 100 }, { ...videoSelection, resolution: '4k' }, { ...videoSelection, model: 'unknown' }, { ...videoSelection, execute: true }, null]) {
    assert.equal((await post(invalid)).status, 400);
  }
  assert.equal(requests.length, calls, 'invalid selections fail before calling the planner');
});

test('saved specifications retain each tab and repair options when the model changes', () => {
  const { normalizeAgentGenerationSettings } = createLoader()(path.join(root, 'src/features/agent/generation-settings.ts'));
  const saved = { kind: 'video', image: { model: 'gpt-image-2', aspectRatio: '9:16', size: '4K', count: 3 }, video: { model: 'minimax-h3', aspectRatio: '1:1', resolution: '768p', duration: 10 } };
  assert.deepEqual(normalizeAgentGenerationSettings(saved, ['gpt-image-2'], 'gpt-image-2', 'minimax-h3'), saved);
  const changed = normalizeAgentGenerationSettings({ ...saved, video: { ...saved.video, model: 'old', resolution: '4k', duration: 30 } }, ['gpt-image-2'], 'gpt-image-2', 'minimax-h3');
  assert.deepEqual(changed.image, saved.image);
  assert.deepEqual(changed.video, { model: 'minimax-h3', aspectRatio: '1:1', resolution: '768p', duration: 15 });
});
