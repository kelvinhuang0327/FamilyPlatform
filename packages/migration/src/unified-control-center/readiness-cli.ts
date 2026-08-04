import {
  runReadinessSession,
  type ReadinessSessionOptions,
  type ReadinessSessionRunResult,
} from './readiness-session.js';
import { startAccountingOutcomeLabDemoLauncher } from '../accounting-outcome-lab/demo-launcher.js';

export interface CliArgs {
  readonly check: boolean;
  readonly json: boolean;
  readonly strict: boolean;
  readonly host?: string | undefined;
  readonly port?: number | undefined;
  readonly duration?: number | undefined;
  readonly outputRoot?: string | undefined;
  readonly help: boolean;
}

export function parseCliArgs(args: readonly string[]): CliArgs {
  let check = false;
  let json = false;
  let strict = false;
  let help = false;
  let host: string | undefined = undefined;
  let port: number | undefined = undefined;
  let duration: number | undefined = undefined;
  let outputRoot: string | undefined = undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg) continue;

    if (arg === '--check') {
      check = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--strict') {
      strict = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--host') {
      const next = args[++i];
      if (next) host = next;
    } else if (arg.startsWith('--host=')) {
      const parts = arg.split('=');
      if (parts[1]) host = parts[1];
    } else if (arg === '--port') {
      const next = args[++i];
      if (next) {
        const p = parseInt(next, 10);
        if (!isNaN(p)) port = p;
      }
    } else if (arg.startsWith('--port=')) {
      const parts = arg.split('=');
      if (parts[1]) {
        const p = parseInt(parts[1], 10);
        if (!isNaN(p)) port = p;
      }
    } else if (arg === '--duration') {
      const next = args[++i];
      if (next) {
        const d = parseInt(next, 10);
        if (!isNaN(d)) duration = d;
      }
    } else if (arg.startsWith('--duration=')) {
      const parts = arg.split('=');
      if (parts[1]) {
        const d = parseInt(parts[1], 10);
        if (!isNaN(d)) duration = d;
      }
    } else if (arg === '--output-root') {
      const next = args[++i];
      if (next) outputRoot = next;
    } else if (arg.startsWith('--output-root=')) {
      const parts = arg.split('=');
      if (parts[1]) outputRoot = parts[1];
    }
  }

  return { check, json, strict, host, port, duration, outputRoot, help };
}

export function printHelp(): void {
  console.log(`
Family Migration Control Center - One-Command Readiness Session

Usage:
  npm run migration:readiness [-- [options]]

Options:
  --check               Run preflight, route checks, print decision, write snapshot, and stop immediately.
  --json                Output machine-readable JSON to stdout only (no decorative logs).
  --strict              Enforce non-zero exit code when readiness decision is REVIEW_REQUIRED in check mode.
  --host <host>         Host IP to bind listener (default: 127.0.0.1; public bindings are rejected).
  --port <port>         Port number to bind listener (default: 0 for ephemeral port).
  --duration <seconds>  Automatically shut down interactive session after specified seconds.
  --output-root <dir>   Directory path to write latest.json snapshot (default: .runtime/migration-readiness).
  --help, -h            Show this help text.

Exit Codes:
  0 = Readiness READY or REVIEW_REQUIRED (default check mode)
  2 = Runtime/preflight failure (Node version mismatch, missing node:sqlite, or public bind)
  3 = Server startup failure (port conflict or listener error)
  4 = Route verification failure (one or more of eight demo routes failed)
  5 = Readiness BLOCKED (or REVIEW_REQUIRED under --strict)
  6 = Unexpected internal error
`);
}

export function formatHumanOutput(result: ReadinessSessionRunResult): string {
  const lines: string[] = [];
  lines.push('============================================================');
  lines.push('  Family Migration Control Center - Readiness Session');
  lines.push('============================================================');

  if (result.server) {
    lines.push(`Server listening on loopback: ${result.server.baseUrl}`);
    lines.push('');
    lines.push('URLs:');
    lines.push(`  HTML Control Center: ${result.server.htmlUrl}`);
    lines.push(`  JSON Status:        ${result.server.jsonUrl}`);
  }

  lines.push('');
  lines.push('Runtime Preflight:');
  lines.push(`  Node.js Version: ${result.runtime.detected} (${result.runtime.compatible ? 'Compatible' : 'Incompatible'})`);
  lines.push(`  node:sqlite DatabaseSync: ${result.runtime.databaseSync ? 'Available' : 'Missing'}`);

  if (result.readiness) {
    lines.push('');
    lines.push(`Readiness Decision: ${result.readiness.decision}`);
    lines.push(`  Blockers: ${result.readiness.blockerCount} | Warnings: ${result.readiness.warningCount} | Info: ${result.readiness.infoCount}`);

    if (result.readiness.findings && result.readiness.findings.length > 0) {
      lines.push('');
      lines.push('Findings:');
      for (const finding of result.readiness.findings) {
        lines.push(`  [${finding.severity}] (${finding.source}) ${finding.title}`);
        lines.push(`    Reason:      ${finding.reason}`);
        lines.push(`    Next Action: ${finding.nextAction}`);
        if (finding.detailHtmlPath && result.server) {
          lines.push(`    Detail URL:  ${result.server.baseUrl}${finding.detailHtmlPath}`);
        }
      }
    } else {
      lines.push('');
      lines.push('Findings:');
      lines.push('  ✓ All automated checks passed cleanly.');
    }
  }

  if (result.snapshotPath) {
    lines.push('');
    lines.push(`Readiness Snapshot: ${result.snapshotPath}`);
  }

  if (result.error) {
    lines.push('');
    lines.push('Error:');
    lines.push(`  ${result.error}`);
  }

  lines.push('============================================================');
  return lines.join('\n');
}

export function formatJsonOutput(result: ReadinessSessionRunResult): string {
  const output: any = {
    runtime: {
      detected: result.runtime.detected,
      compatible: result.runtime.compatible,
      databaseSync: result.runtime.databaseSync,
    },
  };

  if (result.server) {
    output.server = {
      baseUrl: result.server.baseUrl,
      htmlUrl: result.server.htmlUrl,
      jsonUrl: result.server.jsonUrl,
    };
  }

  if (result.readiness) {
    output.readiness = {
      decision: result.readiness.decision,
      blockerCount: result.readiness.blockerCount,
      warningCount: result.readiness.warningCount,
      infoCount: result.readiness.infoCount,
    };
    output.findings = result.readiness.findings ?? [];
  }

  if (result.snapshotPath) {
    output.snapshotPath = result.snapshotPath;
  }

  if (result.error) {
    output.error = result.error;
  }

  return JSON.stringify(output, null, 2);
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseCliArgs(argv);

  if (parsed.help) {
    printHelp();
    return 0;
  }

  const options: ReadinessSessionOptions = {
    host: parsed.host,
    port: parsed.port,
    check: parsed.check,
    json: parsed.json,
    strict: parsed.strict,
    duration: parsed.duration,
    outputRoot: parsed.outputRoot,
  };

  if (!parsed.check) {
    // Interactive mode: launch server, print details, keep running until SIGINT/SIGTERM or duration
    let instance: Awaited<ReturnType<typeof startAccountingOutcomeLabDemoLauncher>> | null = null;
    let isShuttingDown = false;

    const sessionResult = await runReadinessSession({
      ...options,
      check: false, // keep server running
    });

    if (parsed.json) {
      console.log(formatJsonOutput(sessionResult));
    } else {
      console.log(formatHumanOutput(sessionResult));
    }

    if (sessionResult.exitCode !== 0 && !sessionResult.server) {
      if (!parsed.json && sessionResult.error) {
        console.error(sessionResult.error);
      }
      return sessionResult.exitCode;
    }

    // In interactive mode, if preflight/server/route failed, stop and exit
    if (sessionResult.exitCode !== 0 && sessionResult.exitCode !== 5) {
      return sessionResult.exitCode;
    }

    // Re-bind signal handlers to shut down server
    if (sessionResult.server) {
      const shutdown = async (signal: string) => {
        if (isShuttingDown) return;
        isShuttingDown = true;
        if (!parsed.json) {
          console.log(`\nReceived ${signal}, shutting down Migration Readiness Session...`);
        }
        process.exit(sessionResult.exitCode);
      };

      process.on('SIGINT', () => void shutdown('SIGINT'));
      process.on('SIGTERM', () => void shutdown('SIGTERM'));

      if (parsed.duration && parsed.duration > 0) {
        setTimeout(() => {
          void shutdown('DURATION_EXPIRED');
        }, parsed.duration * 1000);
      }
    }

    return sessionResult.exitCode;
  } else {
    // Check mode: run session (which stops server), print output, exit
    const sessionResult = await runReadinessSession(options);

    if (parsed.json) {
      console.log(formatJsonOutput(sessionResult));
    } else {
      console.log(formatHumanOutput(sessionResult));
      if (sessionResult.error) {
        console.error(sessionResult.error);
      }
    }

    return sessionResult.exitCode;
  }
}

if (
  process.argv[1] &&
  (process.argv[1].endsWith('readiness-cli.ts') ||
    process.argv[1].endsWith('readiness-cli.js') ||
    import.meta.url === `file://${process.argv[1]}`)
) {
  main().then(code => {
    process.exitCode = code;
  }).catch(err => {
    console.error('Unexpected CLI error:', err);
    process.exit(6);
  });
}
