import { runMachineChecks, printChecks, requiredPassed } from "./checks.js";
import { printDoctor, runDoctor, type DoctorDeps } from "./doctor.js";
import { createOutput } from "./output.js";

export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
  isTTY: boolean;
  env: Record<string, string | undefined>;
}

export type CliDeps = DoctorDeps;

export const EXIT_USAGE = 64;

export const HELP_TEXT = `Usage: debt-crew <command> [options]

Commands:
  setup     check this machine and set up the crew (more steps coming)
  doctor    re-run every check; --json for machine output
  help      show this text

Options:
  --tirion-bin <path>   path to the Tirion binary
`;

export function parseArgs(argv: readonly string[]): { command: string; json: boolean; tirionBin?: string } {
  let json = false;
  let tirionBin: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--json") json = true;
    else if (a === "--tirion-bin") tirionBin = argv[++i];
    else rest.push(a);
  }
  return { command: rest[0] ?? "help", json, tirionBin };
}

export async function runCli(argv: readonly string[], io: CliIo, deps: CliDeps): Promise<number> {
  const args = parseArgs(argv);
  const out = createOutput({ write: io.out, isTTY: io.isTTY, env: io.env });
  const withBin = args.tirionBin ? { ...deps, tirionBin: args.tirionBin } : deps;
  if (args.command === "help" || args.command === "--help" || args.command === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (args.command === "doctor") {
    const report = await runDoctor(withBin);
    if (args.json) io.out(`${JSON.stringify(report, null, 2)}\n`);
    else printDoctor(out, report);
    return report.ok ? 0 : 1;
  }
  if (args.command === "setup") {
    out.header(1, 8, "Machine");
    out.checking("checking the machine");
    const results = await runMachineChecks(withBin);
    printChecks(out, results);
    if (!requiredPassed(results)) {
      out.text("\nFix the failed checks above, then run setup again.");
      return 1;
    }
    out.text("\nnext steps not built yet");
    return 0;
  }
  io.err(`unknown command: ${args.command}\n\n${HELP_TEXT}`);
  return EXIT_USAGE;
}
