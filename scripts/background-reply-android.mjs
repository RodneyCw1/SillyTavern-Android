import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { createAndroidDevice, until, verifyInstalledApk } from './android-test-tools.mjs';
import { waitForAcceptanceReady } from './folder-export-acceptance.mjs';

// Only the disposable GitHub-hosted emulator. No external provider or user data.
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.env.ANDROID_SERIAL, 'emulator-5554');
const device = createAndroidDevice();
const pkg = device.packageName;
const shell = (...args) => device.text('shell', ...args);
const calls = [];
let pauseMidStream = false;
const model = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (!req.url.endsWith('/chat/completions')) {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ data: [{ id: 'mock' }] }));
    }
    const stream = !!JSON.parse(raw).stream;
    const reply = '后台回复完成😀' + (calls.length + 1);
    const gate = Promise.withResolvers();
    calls.push({ reply, stream, finish: gate.resolve });
    // Hold back all or part of the reply until the app leaves the screen.
    if (!pauseMidStream) await gate.promise;
    if (!stream) {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] }));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const content of [reply.slice(0, 2), reply.slice(2)]) {
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');
        await gate.promise;
        await delay(250);
    }
    res.end('data: [DONE]\n\n');
});
let browser, page;
async function connect() {
    const pid = await until(() => shell('pidof', pkg));
    const port = device.forward('localabstract:webview_devtools_remote_' + pid);
    browser = await until(() => puppeteer.connect({ browserURL: 'http://127.0.0.1:' + port, defaultViewport: null }));
    page = await until(async () => (await browser.pages()).find(p => p.url().startsWith('http://127.0.0.1:17614/')), 180000);
    page.on('pageerror', e => console.warn('WebView error:', e.message.slice(0, 180)));
    await waitForAcceptanceReady(page);
}
async function openChat() {
    await page.evaluate(async () => {
        const ctx = SillyTavern.getContext();
        const name = 'BackgroundFixture';
        if (!ctx.characters.some(c => c.avatar === name + '.png')) {
            const response = await fetch('/api/characters/create', { method: 'POST', headers: ctx.getRequestHeaders(),
                body: JSON.stringify({ ch_name: name, file_name: name, description: 'Synthetic data', first_mes: '开始' }) });
            if (!response.ok) throw new Error('Fixture creation failed: ' + response.status);
            await ctx.getCharacters();
        }
        const current = SillyTavern.getContext();
        const index = current.characters.findIndex(c => c.avatar === name + '.png');
        if (index < 0) throw new Error('Missing synthetic character');
        if (Number(current.characterId) !== index || !current.chatId) await current.selectCharacterById(index);
    });
    await page.waitForFunction(() => {
        const ctx = SillyTavern.getContext();
        return ctx.characters[ctx.characterId]?.avatar === 'BackgroundFixture.png' && ctx.chat.length && ctx.chatId;
    });
}
async function checkReply(url, stream, recreate, reload = false) {
    pauseMidStream = reload;
    const index = calls.length;
    const prompt = '测试' + index;
    const before = await page.evaluate(async ({ url, stream, prompt }) => {
        const ctx = SillyTavern.getContext();
        $('#main_api').val('openai').trigger('change');
        Object.assign(ctx.chatCompletionSettings, { chat_completion_source: 'custom', custom_url: url, custom_model: 'mock', stream_openai: stream });
        (await import('/script.js')).setOnlineStatus('mock');
        $('#send_textarea').val(prompt);
        const length = ctx.chat.length;
        window.backgroundProbe = prompt;
        void ctx.generate('normal').catch(e => console.error(e.message));
        return length;
    }, { url, stream, prompt });
    const call = await until(() => calls[index], 40000);
    assert.equal(call.stream, stream);
    if (reload) await page.waitForFunction(() => SillyTavern.getContext().streamingProcessor?.result === '后台', { timeout: 15000 });
    const jobId = await until(() => page.evaluate(async () => {
        const jobs = await (await fetch('/api/android/jobs')).json();
        return jobs.find(j => j.state === 'running' && j.context.type === 'normal')?.id;
    }), 12000);
    const runtime = shell('pidof', pkg + ':runtime');
    const main = shell('pidof', pkg);
    assert.match(main, /^\d+$/);
    assert.notEqual(main, runtime);
    shell('am', 'start', '-W', '-a', 'android.settings.SETTINGS');
    await delay(2100);
    assert.match(shell('dumpsys', 'activity', 'activities').split('\n').find(l => /topResumedActivity|mResumedActivity/.test(l)) || '', /com.android.settings/);
    if (recreate) {
        await browser.disconnect();
        // Simulate reclaiming the stopped UI process, leaving the foreground service intact.
        device.text('exec-out', 'run-as', pkg, 'kill', '-9', main);
    }
    const metadata = () => JSON.parse(device.readPrivate('generation-results/' + jobId + '.json'));
    if (reload) {
        device.start();
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForAcceptanceReady(page);
        await openChat();
        const info = metadata();
        console.log({ reload, stream, stateBeforeFinish: info.state });
        assert.equal(info.state, 'running');
    }
    call.finish();
    const job = await until(() => {
        const info = metadata();
        return info.finishedAt && info;
    }, 20000);
    console.log({ stream, recreate, state: job.state, bytes: job.bytes, acknowledged: job.acknowledged });
    assert.equal(job.state, 'complete');
    assert.equal(shell('pidof', pkg + ':runtime'), runtime);
    if (!reload) device.start();
    if (recreate) assert.notEqual(shell('pidof', pkg), main);
    if (recreate) { await connect(); await openChat(); }
    assert.equal(await page.evaluate(() => window.backgroundProbe), recreate || reload ? undefined : prompt, 'Expected WebView lifecycle');
    const inspect = () => page.evaluate(async () => {
        const ctx = SillyTavern.getContext();
        const saved = await (await fetch('/api/chats/get', { method: 'POST', headers: ctx.getRequestHeaders(),
            body: JSON.stringify({ avatar_url: ctx.characters[ctx.characterId].avatar, file_name: ctx.chatId }) })).json();
        return { length: ctx.chat.length, shown: ctx.chat.at(-1)?.mes, saved: saved.at(-1)?.mes, user: saved.at(-2)?.mes,
            copies: saved.filter(m => m.mes === ctx.chat.at(-1)?.mes).length };
    });
    await until(async () => (await inspect()).shown === call.reply && metadata().acknowledged, 15000).catch(() => {});
    const result = await inspect();
    console.log({ before, result, acknowledged: metadata().acknowledged, modelCalls: calls.length - index });
    assert.equal(result.shown, call.reply);
    assert.equal(result.saved, call.reply);
    assert.equal(result.user, prompt);
    assert.equal(result.copies, 1);
    assert.equal(result.length, before + 2);
    assert.ok(metadata().acknowledged);
    assert.equal(calls.length, index + 1);
}
try {
    await verifyInstalledApk(device, '.local/app-debug.apk');
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    const url = 'http://127.0.0.1:' + device.reverse(model.address().port) + '/v1';
    device.start();
    await connect();
    await openChat();
    for (const recreate of [false, true]) {
        for (const stream of [true, false]) await checkReply(url, stream, recreate);
    }
    await checkReply(url, true, false, true);
} finally {
    for (const call of calls) call.finish();
    await browser?.disconnect();
    device.close();
    model.closeAllConnections();
    model.close();
}
