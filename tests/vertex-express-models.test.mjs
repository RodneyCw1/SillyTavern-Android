import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import puppeteer from 'puppeteer-core';

const chrome = [
    process.env.ST_TEST_CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(file => file && existsSync(file));

test('Vertex Express exposes three Gemini 4 choices and resets only a Full-only selection', {
    skip: !chrome && !process.env.GITHUB_ACTIONS && 'Chromium is required',
}, async t => {
    assert.ok(chrome, 'A browser is required in CI to check the Vertex model selector');
    const html = await readFile(new URL('../server/public/index.html', import.meta.url), 'utf8');
    const source = await readFile(new URL('../server/public/scripts/openai.js', import.meta.url), 'utf8');
    const select = html.match(/<select id="model_vertexai_select">[\s\S]*?<\/select>/)?.[0];
    const handler = source.match(/function onVertexAIAuthModeChange\(\) \{[\s\S]*?\n\}/)?.[0];
    const fallback = source.match(/vertexai_model:\s*'([^']+)'/)?.[1];
    assert.ok(select && handler && fallback);

    // Use the real picker, jQuery and auth handler without connecting to Google.
    const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setContent(`<div id="vertexai_form"><input id="mode">${select}</div>`);
    await page.addScriptTag({ path: 'server/public/lib/jquery-3.5.1.min.js' });
    await page.addScriptTag({ content: `
        const oai_settings = {}, default_settings = { vertexai_model: ${JSON.stringify(fallback)} };
        function saveSettingsDebounced() {}
        ${handler}
        $('#mode').on('change', onVertexAIAuthModeChange);
    ` });
    const changeMode = (mode, value) => page.evaluate(({ mode, value }) => {
        const models = document.querySelector('#model_vertexai_select');
        if (value) models.value = value;
        $('#mode').val(mode).trigger('change');
        const available = [...models.options].filter(option =>
            !option.matches(':disabled') && getComputedStyle(option).display !== 'none'
            && getComputedStyle(option.parentElement).display !== 'none');
        return { selected: models.value, options: available.map(option => option.value) };
    }, { mode, value });

    const shared = ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-helium'];
    const carbon = 'gemini-4-carbon';
    const full = await changeMode('full', carbon);
    assert.equal(full.selected, carbon);
    assert.ok(full.options.includes(carbon));
    const express = await changeMode('express');
    assert.equal(express.selected, fallback);
    assert.ok(express.options.includes('gemini-3.8-flash'));
    assert.deepEqual(express.options, full.options.filter(id => id !== carbon));
    for (const id of [...shared, 'gemini-3.8-flash']) {
        assert.ok(express.options.includes(id));
        const restored = await changeMode('full', id);
        assert.equal(restored.selected, id);
        assert.deepEqual(restored.options, full.options);
        assert.equal((await changeMode('express')).selected, id);
    }
});
