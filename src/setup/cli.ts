import { runMachineChecks, printChecks, requiredPassed } from "./checks.js";
import { printDoctor, runDoctor, type DoctorDeps } from "./doctor.js";
import { createOutput } from "./output.js";
import { makeLiveValidator, runWizard, type SetupFlags, type WizardDeps } from "./wizard.js";

export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
  isTTY: boolean;
  env: Record<string, string | undefined>;
}

export type CliDeps = DoctorDeps & { wizard?: WizardDeps };

export const EXIT_USAGE = 64;

export const HELP_TEXT = `Usage: debt-crew <command> [options]

Commands:
  setup     check this machine, ask questions, validate secrets, write the files, prepare, dry run, systemd
  doctor    re-run every check; --json for machine output, --live to validate secrets online
  help      show this text

Options:
  --tirion-bin <path>   path to the Tirion binary

Setup without questions (setup --yes):
  --repo <owner/name>  --sonar-org <org>  --sonar-project <key>  --window HH:MM-HH:MM
  --runs <n>  --tirion-model <name>  --tirion-profile <name>  --crew-repo <owner/name>
  --mention <login>  --aws-region <region>  --no-systemd  --skip-dry-run
  Detected from the target repo unless given: --branch <name>  --install-cmd <cmd>
  --build-cmd <cmd>  --test-cmd <cmd>  --lint-cmd <cmd>
  Secrets come from the environment: GITHUB_TOKEN, SONAR_TOKEN, AWS_PROFILE (or the AWS key set),
  AWS_REGION (else --aws-region, else the profile's region, else us-east-1),
  and optionally DISCORD_WEBHOOK_URL.

From a clone: npm run setup -- --yes --repo owner/name ...   and   npm run doctor
`;

export interface ParsedArgs extends SetupFlags {
  command: string;
  json: boolean;
  live?: boolean;
}

const VALUE_FLAGS: Record<string, keyof SetupFlags> = {
  "--tirion-bin": "tirionBin",
  "--repo": "repo",
  "--sonar-org": "sonarOrg",
  "--sonar-project": "sonarProject",
  "--window": "window",
  "--runs": "runs",
  "--tirion-model": "tirionModel",
  "--tirion-profile": "tirionProfile",
  "--crew-repo": "crewRepo",
  "--mention": "mention",
  "--aws-region": "awsRegion",
  "--branch": "branch",
  "--install-cmd": "installCmd",
  "--build-cmd": "buildCmd",
  "--test-cmd": "testCmd",
  "--lint-cmd": "lintCmd",
};

const SWITCH_FLAGS: Record<string, "yes" | "noSystemd" | "skipDryRun" | "live"> = {
  "--yes": "yes",
  "-y": "yes",
  "--no-systemd": "noSystemd",
  "--skip-dry-run": "skipDryRun",
  "--live": "live",
};

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { command: "help", json: false };
  const values = parsed as unknown as Record<string, string | boolean | undefined>;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    const valueKey = VALUE_FLAGS[a];
    const switchKey = SWITCH_FLAGS[a];
    if (a === "--json") parsed.json = true;
    else if (valueKey) values[valueKey] = argv[++i];
    else if (switchKey) values[switchKey] = true;
    else rest.push(a);
  }
  parsed.command = rest[0] ?? "help";
  return parsed;
}

interface SavedHints {
  tirion?: { bin?: unknown };
  target?: { repo?: unknown; installCmd?: unknown };
}

async function readSavedHints(deps: Pick<CliDeps, "readFile" | "configPath">): Promise<SavedHints> {
  try {
    return (JSON.parse(await deps.readFile(deps.configPath)) as SavedHints | null) ?? {};
  } catch {
    return {};
  }
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);

/** The install command known before the questions: the flag, else the saved one unless `--repo` names another repo. */
function knownInstallCmd(args: ParsedArgs, saved: SavedHints): string | undefined {
  if (args.installCmd) return args.installCmd;
  const otherRepo = args.repo !== undefined && args.repo.toLowerCase() !== text(saved.target?.repo)?.toLowerCase();
  return otherRepo ? undefined : text(saved.target?.installCmd);
}

export async function runCli(argv: readonly string[], io: CliIo, deps: CliDeps): Promise<number> {
  const args = parseArgs(argv);
  const out = createOutput({ write: io.out, isTTY: io.isTTY, env: io.env });
  let withBin: CliDeps = args.tirionBin ? { ...deps, tirionBin: args.tirionBin } : deps;
  const saved = await readSavedHints(deps);
  const configTirionBin = text(saved.tirion?.bin);
  if (configTirionBin) withBin = { ...withBin, configTirionBin };
  const installCmd = knownInstallCmd(args, saved);
  if (installCmd) withBin = { ...withBin, installCmd };
  if (args.live && deps.wizard) {
    withBin = { ...withBin, liveValidate: makeLiveValidator(deps.wizard) };
  }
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
    if (!withBin.wizard) {
      out.text("\nnext steps not built yet");
      return 0;
    }
    return runWizard(withBin.wizard, { out, env: io.env }, args);
  }
  io.err(`unknown command: ${args.command}\n\n${HELP_TEXT}`);
  return EXIT_USAGE;
}
