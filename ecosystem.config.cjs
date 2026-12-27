module.exports = {
  apps: [{
    name: 'lexistep',
    script: './serve.js',
    cwd: __dirname,
    instances: 1,
    exec_mode: 'fork',
    min_uptime: '10s',
    max_restarts: 5,
    exp_backoff_restart_delay: 1000,
    env: { LEXISTEP_HOST: '0.0.0.0', LEXISTEP_PORT: '8134' },
  }],
};
