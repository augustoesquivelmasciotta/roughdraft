#!/usr/bin/env node

import { runCli } from "../dist/cli.js";
import { runAndExit } from "./run.mjs";

await runAndExit(runCli);
