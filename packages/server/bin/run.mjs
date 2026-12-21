// Runs the CLI and exits only after stdout and stderr have drained.
//
// A bare `process.exit()` right after the command returns kills the process
// while a piped stdout still holds unwritten data, so a consumer reading
// `roughdraft unanswered --json` through a pipe got about 64 KB and then
// invalid JSON. The hard exit stays (a command may leave handles open that
// would keep Node alive), but only once every earlier write is flushed.

function flush(stream) {
  return new Promise((resolve) => {
    if (!stream || stream.destroyed || stream.writableEnded) {
      resolve();
      return;
    }
    // The callback of an empty write runs once every earlier write on the
    // stream has been handed to the OS (or failed, e.g. EPIPE).
    stream.write("", () => resolve());
  });
}

export async function runAndExit(runCli, argv = process.argv.slice(2)) {
  const exitCode = await runCli(argv);
  await Promise.all([flush(process.stdout), flush(process.stderr)]);
  process.exit(exitCode);
}
