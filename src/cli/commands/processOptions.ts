import type { ProcessOptions } from "./process.js";

export interface ParsedProcessOptions extends ProcessOptions {
  inputPath?: string;
  outputDir: string;
  dryRun: boolean;
  processAll: boolean;
  splitAfterTagging: boolean;
  json: boolean;
  help: boolean;
}

export function parseProcessArgs(args: string[]): ParsedProcessOptions {
  const parsed: ParsedProcessOptions = {
    outputDir: "./output",
    dryRun: false,
    processAll: false,
    splitAfterTagging: false,
    nonInteractive: false,
    json: false,
    help: false,
  };

  const valueOptions = new Map<string, keyof Pick<
    ParsedProcessOptions,
    "inputPath" | "outputDir" | "asin" | "title" | "author"
  >>([
    ["--input", "inputPath"],
    ["-i", "inputPath"],
    ["--output", "outputDir"],
    ["-o", "outputDir"],
    ["--asin", "asin"],
    ["--title", "title"],
    ["--author", "author"],
  ]);

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const optionKey = valueOptions.get(arg);
    if (optionKey) {
      const value = args[index + 1];
      if (!value || value.startsWith("-")) {
        throw new Error(`Missing value for ${arg}`);
      }
      parsed[optionKey] = value;
      index++;
      continue;
    }

    switch (arg) {
      case "--dry-run":
        parsed.dryRun = true;
        break;
      case "--process-all":
        parsed.processAll = true;
        break;
      case "--split":
        parsed.splitAfterTagging = true;
        break;
      case "--non-interactive":
        parsed.nonInteractive = true;
        break;
      case "--json":
        parsed.json = true;
        parsed.nonInteractive = true;
        break;
      case "--help":
      case "-h":
        parsed.help = true;
        break;
      default:
        if (arg.startsWith("-")) {
          throw new Error(`Unknown process option: ${arg}`);
        }
        if (parsed.inputPath) {
          throw new Error("Only one input path can be provided");
        }
        parsed.inputPath = arg;
    }
  }

  if (parsed.asin && !/^[A-Z0-9]{10}$/i.test(parsed.asin)) {
    throw new Error("ASIN must be exactly 10 alphanumeric characters");
  }

  return parsed;
}
