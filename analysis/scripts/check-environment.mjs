import { detectRuntime } from '../server/media.ts';
import { existsSync } from 'node:fs';
if (existsSync('.env')) process.loadEnvFile('.env');
const runtime = await detectRuntime();
console.log(JSON.stringify({ node: process.versions.node, ...runtime }, null, 2));
if (!runtime.ffmpeg || !runtime.ffprobe) process.exitCode = 1;
