#!/usr/bin/env node
'use strict';

const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { socketPath } = require('../lib/cli-control');

function finish(result) {
  process.stdout.write(JSON.stringify(result) + '\n');
  process.exitCode = result.ok ? 0 : 1;
}

const usage = 'node scripts/cli.js status | list-accounts | switch-account <序号或账号UID> | list-videos | select-video <序号> | set-video <抖音作品URL或ID> | refresh | trend <play|digg|comment|follower|collect|share>';
const args = process.argv.slice(2).filter(a => a !== '--json');
const [command, value] = args;
if (command === '--help' || command === '-h') {
  console.log(usage);
} else if (!(['status', 'refresh', 'list-videos', 'list-accounts'].includes(command) && args.length === 1)
  && !(['set-video', 'select-video', 'switch-account', 'trend'].includes(command) && args.length === 2)) {
  finish({ ok: false, error: 'invalid_arguments', usage });
} else {
  const request = { command, ...(command === 'set-video' ? { url: value } : command === 'select-video' ? { index: value } : command === 'switch-account' ? { account: value } : command === 'trend' ? { metric: value } : {}) };
  let completed = false, data = '';
  const client = net.createConnection(socketPath(path.join(os.homedir(), '.douyin-widget')));
  function complete(result) {
    if (completed) return;
    completed = true;
    finish(result);
    client.destroy();
  }
  client.setEncoding('utf8');
  client.setTimeout(300000, () => complete({ ok: false, error: 'timeout', message: '请求可能仍在执行；先用 status 核对，勿盲目重试' }));
  client.on('connect', () => client.write(JSON.stringify(request) + '\n'));
  client.on('data', chunk => {
    data += chunk;
    if (Buffer.byteLength(data) > 32 * 1024 * 1024) return complete({ ok: false, error: 'response_too_large' });
    if (data.includes('\n')) {
      try { complete(JSON.parse(data.slice(0, data.indexOf('\n')))); }
      catch { complete({ ok: false, error: 'invalid_response' }); }
    }
  });
  client.on('end', () => complete({ ok: false, error: 'incomplete_response' }));
  client.on('error', e => complete({ ok: false, error: (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') ? 'app_not_running_or_cli_unavailable' : 'connection_failed', message: '请先打开支持 CLI 的抖音小窗' }));
}
