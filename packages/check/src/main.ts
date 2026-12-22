#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { run } from './cli';

process.exitCode = run(process.argv.slice(2), {
  read: (file) => readFileSync(file, 'utf8'),
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
  env: process.env,
});
