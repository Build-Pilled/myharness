import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { REPO } from "./support/fixture.ts";

test("daemon survives Claude Code exit after its bot directory is retired, logs scope, and serves another session", { timeout: 90000 }, async () => {
  const script = `
    import assert from 'node:assert/strict';
    import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { tmpdir } from 'node:os';
    import { MockLLM } from './test/support/mock-llm.ts';
    import { makeHome, waitUntil } from './test/support/fixture.ts';
    import { startDaemon, settled } from './test/support/daemon.ts';
    const mock = new MockLLM();
    await mock.start();
    const scratch = mkdtempSync(join(tmpdir(), 'myharness-retirement-'));
    process.env.CLAUDE_CONFIG_DIR = join(scratch, 'claude-config');
    const wrapper = join(scratch, 'claude-wrapper');
    writeFileSync(wrapper, '#!/bin/sh\\nexport HOME=' + JSON.stringify(join(scratch, 'claude-home')) + ' ANTHROPIC_BASE_URL=http://127.0.0.1:' + mock.port + ' ANTHROPIC_API_KEY=mock-key CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1\\nexec claude "$@"\\n');
    chmodSync(wrapper, 0o755);
    const { home, env } = makeHome(mock, [{ id: 'retiring', model: 'claude-code/claude-sonnet-5-5' }, { id: 'healthy' }], { claude: wrapper });
    const { d, call } = await startDaemon(home, env);
    // Test-only crash cleanup: monitor observes but does not handle exceptions.
    process.once('uncaughtExceptionMonitor', () => {
      for (const live of d.procs.all()) { live.agent.rpc?.terminate('SIGTERM'); live.agent.child?.kill('SIGTERM'); }
    });
    process.once('SIGTERM', async () => { await d.stop(); await mock.stop(); process.exit(1); });
    try {
      // Both bots begin without sessions/; this exercises first launch and nested
      // workspace creation under an existing bot anchor for both engines.
      const { session: healthy } = await call('POST', '/sessions/healthy/latest/say', { text: 'before retirement' });
      await settled(call, 'healthy', healthy, 1);
      const { session } = await call('POST', '/sessions/retiring/latest/say', { text: 'wait for retirement MOCK_SLOW 15000' });
      await waitUntil(() => mock.requests.some(r => JSON.stringify(r.messages).includes('wait for retirement')), 30000);
      const live = d.procs.get('retiring', session);
      assert.ok(live?.running);
      const retired = join(home, 'retired-bots');
      mkdirSync(retired);
      renameSync(join(home, 'bots', 'retiring'), join(retired, 'retiring'));
      // This test owns the engine process via the daemon it started.
      live.agent.child.kill('SIGTERM');
      await waitUntil(() => !d.procs.get('retiring', session), 15000);
      await new Promise(r => setTimeout(r, 150));
      assert.equal((await call('GET', '/health')).ok, true);
      await call('POST', '/sessions/healthy/' + healthy + '/say', { text: 'after retirement' });
      const view = await settled(call, 'healthy', healthy, 2);
      assert.ok(view.messages.some(m => m.role === 'assistant' && m.text.includes('after retirement')));
      assert.equal(existsSync(join(home, 'bots', 'retiring')), false, 'late callbacks must not resurrect the bot');
      console.log('RETIREMENT_RESULT ' + JSON.stringify({ session, home }));
    } finally { await d.stop(); await mock.stop(); }
  `;
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd: REPO, env: process.env, timeout: 85000 });
  const result = JSON.parse(stdout.match(/RETIREMENT_RESULT (.+)/)![1]);
  assert.match(stderr, /\[scoped-io\] bot=retiring session=/);
  assert.ok(stderr.includes(`session=${result.session}`), stderr);
  assert.ok(stderr.includes(`${result.home}/bots/retiring/sessions/${result.session}.outbound.json`), stderr);
  assert.match(stderr, /ENOENT/);
});
