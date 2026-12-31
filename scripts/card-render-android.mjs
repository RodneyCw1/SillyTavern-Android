import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import { createAndroidDevice, until, verifyInstalledApk } from './android-test-tools.mjs';
import { waitForAcceptanceReady } from './folder-export-acceptance.mjs';

// Run the installed core, including its real regex, Markdown and sanitizer stages.
// Deliberately don't load a private character, third-party renderer or model.
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.env.ANDROID_SERIAL, 'emulator-5554');
const device = createAndroidDevice();
let browser;
try {
    assert.equal(device.text('shell', 'getprop', 'ro.kernel.qemu'), '1');
    await verifyInstalledApk(device, '.local/app-debug.apk');
    device.start();
    const pid = await until(() => device.text('shell', 'pidof', device.packageName));
    const port = device.forward('localabstract:webview_devtools_remote_' + pid);
    browser = await until(() => puppeteer.connect({ browserURL: 'http://127.0.0.1:' + port, defaultViewport: null }));
    const page = await until(async () => (await browser.pages()).find(p => p.url().startsWith('http://127.0.0.1:17614/')), 180000);
    await waitForAcceptanceReady(page);
    const rows = await page.evaluate(async () => {
        const ctx = SillyTavern.getContext();
        const core = await import('/script.js');
        const { protectAndroidHtmlBlocks } = await import('/scripts/android-html-blocks.js');
        if (!window.AndroidHost) throw new Error('Missing native host');
        const settings = ctx.extensionSettings;
        const previous = settings.regex;
        const fence = String.fromCharCode(96).repeat(3);
        const action = '<action_info>ROLL_7</action_info>';
        const tail = '<JSONPatch>\n[{"op":"replace","path":"/score","value":"PASS_7"}]\n</JSONPatch>\n\n' +
            '<details><summary>SUMMARY_7</summary>\n\nEND_OF_TURN.\n\n</details>';
        const reply = action + '\n\n' + tail;
        const panel = '<!doctype html>\n<html><body><div>$1</div>\n<script>\n' +
            'const PanelConfig = { label: "DEMO_PANEL" };\n</script>\n</body></html>';
        const template = fence + 'html\n' + panel + '\n' + fence;
        const wrap = (body, delimiter = fence) => delimiter + '\n' + body + '\n' + delimiter;
        // The input contains only declarative tags. All markup and fences come
        // from independent synthetic display rules; no original message text.
        const tagged = [
            '<recorder_output>', '<recorder_body>', '<tp>TEST</tp>', '<gametxt>',
            '<char_info>UNIT_7</char_info>', '', 'BEFORE_PANEL.', '',
            '<action_info>', '{CHECK}', '| P1 | HP [10/10] |', '| P2 | HP [8/8] |', '</action_info>',
            '', 'AFTER_PANEL.', '', '</gametxt>', '</recorder_body>', '<recorder_after_format>',
            '<UpdateVariable>', '<Analysis>METRIC</Analysis>',
            '<JSONPatch>', '[{"op":"replace","path":"/score","value":"PASS_7"}]', '</JSONPatch>',
            '</UpdateVariable>', '<summary>END_OF_TURN.</summary>', '</recorder_after_format>',
            '</recorder_output>', '', '<StatusPlaceHolderImpl/>',
        ].join('\n');
        const displayRule = (findRegex, replaceString) => ({
            scriptName: 'Synthetic display rule', findRegex, replaceString,
            markdownOnly: true, placement: [2], substituteRegex: 0, trimStrings: [],
        });
        const before = displayRule('/<char_info>(.*?)<\\/char_info>/g', '<strong>$1</strong>');
        const summary = displayRule('/<summary>(.*?)<\\/summary>/g', '<details><summary>SUMMARY_7</summary>$1</details>');
        const status = displayRule('/<StatusPlaceHolderImpl\\/>/g', fence + 'html\n<html><body>STATUS_7</body></html>\n' + fence);
        const update = displayRule('/<UpdateVariable>([\\s\\S]*?)<\\/UpdateVariable>/g', '<details>$1</details>');
        const rules = [summary, update, status];
        const inlineEnd = fence + 'html\n' + panel + fence;
        const joinLines = displayRule('/<\\/html>\\n' + fence + '/g', '</html>' + fence);
        const large = template.replace('DEMO_PANEL', 'X'.repeat(270000));
        const hideExample = displayRule('/<demo>[\\s\\S]*?<\\/demo>/g', '');
        const withExample = template.replace('</script>', 'const example = "<demo>";\n</script>');
        const taggedExample = tagged.replace('<Analysis>', '<demo>EXAMPLE</demo>\n<Analysis>');
        const samples = [
            ['complete', reply, template],
            ['outer-fence', wrap(reply), template],
            ['outer-html', fence + 'html\n' + reply + '\n' + fence, template],
            ['nested-action-only', wrap(action) + '\n\n' + tail, template],
            ['inline-action-open', 'TEXT ' + action + '\n\n' + tail, template],
            ['nested-data', action + '\n\n' + wrap(wrap(tail)), template],
            ['outer-tilde', wrap(reply, '~~~'), template],
            ['missing-action-end', reply.replace('</action_info>', ''), template],
            ['missing-panel-fence', reply, fence + 'html\n' + panel],
            ['adjacent-close', reply, fence + 'html\n' + panel + fence],
            ['fenced-data', action + '\n\n' + wrap(tail), template],
            ['extra-fence-before-data', action + '\n\n' + fence + '\n' + tail, template],
            ['actual-truncation', reply.slice(0, reply.indexOf('PASS_7')), template],
            ['large-complete', reply, template.replace('DEMO_PANEL', 'X'.repeat(270000))],
            ['large-outer-fence', wrap(reply), template.replace('DEMO_PANEL', 'X'.repeat(270000))],
            ['tagged-control', tagged, template, rules],
            ['tagged-joined-close', tagged, inlineEnd, rules],
            ['tagged-join-rule', tagged, template, [joinLines, ...rules]],
            ['tagged-join-rule-before', tagged, template, rules, [joinLines]],
            ['tagged-join-rule-large', tagged, large, [joinLines, ...rules]],
            ['tagged-joined-no-status', tagged, inlineEnd, [summary, update]],
            ['tagged-unterminated', tagged, fence + 'html\n' + panel, rules],
            ['tagged-indented-close', tagged, template.replace('\n' + fence, '\n    ' + fence), rules],
            ['tagged-extra-blank', tagged, template.replace('\n' + fence, '\n\n' + fence), rules],
            ['tagged-inline-ticks', tagged, template.replace('</script>', 'const delim = "' + fence + '";\n</script>'), rules],
            ['tagged-greedy-rule', taggedExample, withExample, [hideExample, ...rules]],
            ['tagged-reordered-rule', taggedExample, withExample, rules, [hideExample]],
            ['tagged-large-protected', taggedExample, withExample.replace('DEMO_PANEL', 'X'.repeat(270000)), [hideExample, ...rules]],
            ['tagged-cut-off', tagged.slice(0, tagged.indexOf('PASS_7')), template, rules],
        ];
        let afterRegex;
        ctx.messageFormatter.addHook(text => { afterRegex = text; return text; }, { stage: ctx.messageFormatter.stage.AFTER_REGEX });
        const results = [];
        try {
            for (const [name, input, replaceString, later = [], earlier = []] of samples) {
                settings.regex = [before, ...earlier, displayRule('/<action_info>([\\s\\S]*?)<\\/action_info>/g', replaceString), ...later];
                const cleaned = core.cleanUpMessage({ getMessage: input, isImpersonate: false, isContinue: false, stoppingStrings: [] });
                afterRegex = null;
                const formatted = ctx.messageFormatting(cleaned, 'Synthetic', false, false, 1);
                const root = document.createElement('template');
                root.innerHTML = formatted;
                const dom = root.content;
                const code = [...dom.querySelectorAll('pre code')].map(node => node.textContent);
                const inside = marker => code.some(text => text.includes(marker));
                const outside = dom.cloneNode(true);
                outside.querySelectorAll('pre').forEach(node => node.remove());
                const expectedPanel = panel.replace('$1', input.match(/<action_info>([\s\S]*?)<\/action_info>/)?.[1] ?? '');
                results.push({
                    name, full: input.includes('END_OF_TURN.'),
                    cleanedEnd: cleaned.includes('END_OF_TURN.'), expanded: afterRegex.includes('PanelConfig'),
                    joined: afterRegex.includes('</html>' + fence),
                    protected: protectAndroidHtmlBlocks(afterRegex, { android: true, render: true }).text !== afterRegex,
                    codeBlocks: code.length, panelIntact: code.some(text => text.trim() === expectedPanel),
                    charRendered: dom.querySelector('strong')?.textContent === 'UNIT_7',
                    afterPanelInCode: inside('AFTER_PANEL.'), merged: code.some(text => text.includes('PanelConfig') && text.includes('SUMMARY_7')),
                    scriptInCode: inside('PanelConfig'), scriptVisible: dom.textContent.includes('PanelConfig'),
                    patchInCode: inside('PASS_7'), literalQ: inside('<q>'),
                    summaryInCode: inside('SUMMARY_7'), summaryElement: !!dom.querySelector('details summary'),
                    looseFence: outside.textContent.includes(fence), scriptNodes: dom.querySelectorAll('script').length,
                });
            }
        } finally { settings.regex = previous; }
        return results;
    });
    for (const row of rows) console.log('CARD ' + JSON.stringify(row));
    for (const row of rows) {
        assert.equal(row.scriptNodes, 0, row.name);
        assert.equal(row.cleanedEnd, row.full, row.name);
    }
    for (const name of ['complete', 'large-complete', 'tagged-control']) {
        const row = rows.find(x => x.name === name);
        assert.ok(row.expanded && row.scriptInCode && row.summaryElement && !row.summaryInCode, name);
    }
    assert.ok(rows.find(x => x.name === 'tagged-control').charRendered);
    assert.equal(rows.find(x => x.name === 'missing-action-end').expanded, false);
    assert.equal(rows.find(x => x.name === 'actual-truncation').summaryElement, false);
} finally {
    await browser?.disconnect();
    device.close();
}
