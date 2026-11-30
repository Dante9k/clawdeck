// A fixed launcher avoids inheriting source argv, entrypoints, environment or tokens.
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const official = fs.existsSync('/app/dist/index.js');
const command = official ? process.execPath : 'openclaw';
const args = [
  ...(official ? ['/app/dist/index.js'] : []),
  'gateway',
  '--bind',
  'lan',
  '--port',
  '18789',
];
const child = spawn(command, args, { stdio: 'inherit', shell: false });
child.on('error', () => {
  console.error('ClawDeck: unable to start OpenClaw CLI');
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
