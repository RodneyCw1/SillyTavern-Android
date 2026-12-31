import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';

const source = await readFile(new URL('../server/public/scripts/android-standalone.js', import.meta.url), 'utf8');
const endpoint = '/api/backends/chat-completions/generate';
const raw = 'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"hidden"},{"text":"回复😀"}]},"finishReason":"STOP"}]}\n\n';
const content = Buffer.from(raw);

function fixture() {
    const storage = new Map();
    const localStorage = {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key),
    };
    const state = { offsets: [], starts: 0, saves: [], acks: 0, cancels: 0, read: offset => new Response(content.subarray(offset)) };
    const chat = [{ is_user: true, name: 'User', send_date: 123, mes: '出发' }];
    function open() {
        const events = {};
        const ctx = {
            chat, chatId: 'fixture', chatMetadata: { integrity: 'original' }, characterId: 0, characters: [{ avatar: 'A.png' }],
            name2: 'A', eventTypes: { GENERATION_STARTED: 'start', GENERATION_STOPPED: 'stop', GENERATION_ENDED: 'end',
                APP_READY: 'ready', CHAT_CHANGED: 'chat', CHAT_LOADED: 'loaded' },
            eventSource: { on(name, listener) { events[name] = listener; } },
            isGenerating: () => false,
            async saveReply({ getMessage }) { chat.push({ mes: getMessage, is_user: false, extra: {} }); },
            async saveChat() {
                await window.fetch('/api/chats/save', { method: 'POST', body: JSON.stringify({ file_name: ctx.chatId, avatar_url: 'A.png', chat }) });
            },
        };
        const window = { localStorage, SillyTavern: { getContext: () => ctx }, async fetch(url, options) {
            if (url === '/api/android/jobs') {
                state.starts++;
                const { id, context } = JSON.parse(options.body);
                state.job = { id, context, endpoint, createdAt: Date.now(), status: 200, state: 'complete', bytes: content.length };
                return Response.json(state.job, { status: 202 });
            }
            if (url === '/api/chats/save') {
                state.saves.push(JSON.parse(options.body).chat);
                return Response.json({}, { status: state.saveStatus ?? 200 });
            }
            if (url.endsWith('/cancel')) { state.cancels++; return Response.json({}); }
            if (url.endsWith('/ack')) { state.acks++; state.job.acknowledged = true; return Response.json({}); }
            if (url.includes('/content')) {
                const offset = Number(new URL(url, 'http://localhost').searchParams.get('offset'));
                state.offsets.push(offset);
                return state.read(offset);
            }
            assert.equal(url, '/api/android/jobs/' + state.job.id);
            return Response.json(state.job);
        } };
        let bootstrap;
        const location = new URL('http://127.0.0.1:17614/');
        const document = { addEventListener(name, listener) { events[name] = listener; } };
        vm.runInNewContext(source, { location, window, document, localStorage, console, URL, Request, Response,
            ReadableStream, AbortController, DOMException, TextEncoder, TextDecoder, crypto,
            setInterval: cb => { bootstrap = cb; }, clearInterval() {}, setTimeout: cb => setTimeout(cb, 3), clearTimeout });
        bootstrap();
        return { ctx, events, api: window.STAndroid, async generate(signal) {
            events.start('normal');
            return window.fetch(endpoint, { method: 'POST', body: JSON.stringify({ chat_completion_source: 'vertexai', stream: true }), signal });
        } };
    }
    return { state, chat, open };
}

test('background: a dropped first read reconnects to the existing job without another generation', async () => {
    const { state, open } = fixture();
    state.read = () => {
        if (state.offsets.length === 1) throw new TypeError('WebView connection lost before first byte');
        return new Response(content);
    };
    assert.equal(await (await open().generate()).text(), raw);
    assert.deepEqual(state.offsets, [0, 0]);
    assert.equal(state.starts, 1);
    assert.equal(state.cancels, 0);
});

test('background: early EOF resumes inside a UTF-8 character before accepting a complete job', async () => {
    const { state, open } = fixture();
    const cut = content.indexOf('😀') + 2;
    state.read = offset => new Response(offset ? content.subarray(offset) : content.subarray(0, cut));
    assert.equal(await (await open().generate()).text(), raw);
    assert.deepEqual(state.offsets, [0, cut]);
    assert.equal(state.starts, 1);
});

async function losePage(h, signal) {
    const { state, open } = h;
    state.read = () => new Promise(() => {});
    const page = open();
    void page.generate(signal);
    for (let i = 0; i < 100 && !state.offsets.length; i++) await delay(5);
    assert.deepEqual(state.offsets, [0]);
    state.read = () => new Response(content);
    return page;
}

test('background: recreation before first byte restores and saves one matching reply', async () => {
    const h = fixture();
    const { state, chat, open } = h;
    await losePage(h);
    const { events } = open();
    events.ready?.();
    events.chat?.();
    events.visibilitychange?.();
    for (let i = 0; i < 60 && !state.acks; ++i) await delay(5);
    assert.deepEqual(chat.map(m => m.mes), ['出发', '回复😀']);
    assert.equal(state.starts, 1);
    assert.equal(state.saves.length, 1);
    assert.equal(state.saves[0].at(-1).extra.android_job_complete, true);
    assert.equal(state.acks, 1);
});

test('background: returning while the worker is running awaits its original response', async () => {
    const h = fixture();
    await losePage(h);
    h.state.job.state = 'running';
    h.state.read = async () => {
        await delay(5);
        h.state.job.state = 'complete';
        return new Response(content);
    };
    await h.open().events.visibilitychange();
    assert.equal(h.chat.at(-1).mes, '回复😀');
    assert.equal(h.state.acks, 1);
    assert.equal(h.state.starts, 1);
});

for (const [scenario, change] of Object.entries({
    'another character': ctx => { ctx.characters[0].avatar = 'Other.png'; },
    'another chat': ctx => { ctx.chatId = 'other'; },
    'recreated chat with the same name': ctx => { ctx.chatMetadata.integrity = 'new'; },
    'edited text': ctx => { ctx.chat[0].mes = '回去'; },
    'repeated message': ctx => { ctx.chat[0].send_date++; },
    'another generation': ctx => { ctx.isGenerating = () => true; },
    'failed job': (_, state) => { state.job.state = 'failed'; },
    'cancelled job': (_, state) => { state.job.state = 'cancelled'; },
    'truncated content': (_, state) => { state.read = () => new Response(content.subarray(0, -1)); },
    'edit during fetch': (ctx, state) => { state.read = () => { ctx.chat[0].mes = '编辑'; return new Response(content); }; },
})) {
    test('background: no automatic save for ' + scenario, async () => {
        const h = fixture();
        await losePage(h);
        const { ctx, events } = h.open();
        change(ctx, h.state);
        await events.visibilitychange();
        assert.equal(h.chat.length, 1);
        assert.equal(h.state.saves.length, 0);
        assert.equal(h.state.acks, 0);
    });
}

test('background: a live reader keeps ownership and an explicit stop prevents later recovery', async () => {
    const h = fixture();
    const controller = new AbortController();
    const page = await losePage(h, controller.signal);
    assert.equal(page.api.canResumeStream(controller.signal), true);
    assert.equal(page.api.canResumeStream(new AbortController().signal), false);
    await page.events.visibilitychange();
    assert.deepEqual(h.state.offsets, [0]);
    controller.abort();
    assert.equal(page.api.canResumeStream(controller.signal), false);
    await h.open().events.visibilitychange();
    assert.equal(h.state.cancels, 1);
    assert.equal(h.chat.length, 1);
    assert.equal(h.state.saves.length, 0);
    assert.equal(h.state.acks, 0);
});

test('background: a failed chat save leaves the job recoverable after reopening', async () => {
    const h = fixture();
    await losePage(h);
    h.state.saveStatus = 500;
    await h.open().events.visibilitychange();
    assert.equal(h.state.acks, 0);
    assert.equal(h.chat.at(-1).extra.android_job_complete, false);
    h.chat.pop(); // Reload from the last successful save.
    h.state.saveStatus = 200;
    await h.open().events.visibilitychange();
    assert.equal(h.state.acks, 1);
    assert.equal(h.state.starts, 1);
    assert.equal(h.chat.at(-1).mes, '回复😀');
});
