module.exports = {
  apps: [{
    name: 'lexistep',
    script: './serve.js',
    cwd: __dirname,
    env: { LEXISTEP_HOST: '0.0.0.0', LEXISTEP_PORT: '8134' },
  }],
};
