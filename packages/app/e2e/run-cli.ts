import { runCli } from "../../server/src/cli";

process.exitCode = await runCli(process.argv.slice(2));
