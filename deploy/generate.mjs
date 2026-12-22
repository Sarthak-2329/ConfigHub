import { generate } from './env.mjs';
generate('.env.deploy', process.argv.includes('--demo'));
console.log('Created .env.deploy. Protect this file. Sign in as admin using INITIAL_PASSWORD.');
