#!/usr/bin/env node
// bonum — Bonum's command-line client. See design/specs/cli/commands.md.
import { runCli } from './main.js';

process.exitCode = await runCli(process.argv.slice(2));
