import fs from "fs/promises";
import path from "path";
import {
  getAudioFiles,
  ensureDirectoryExists,
  readProcessedLog,
} from "../core/services/fileService.js";
import { processFile, processFolder } from "./commands/process.js";
import type { ProcessResult } from "./commands/process.js";
import { parseProcessArgs } from "./commands/processOptions.js";
import { split } from "./commands/split.js";
import { displayAppHeader, displayFileStats } from "./ui/display.js";
import { closePrompts } from "./ui/prompts.js";

/**
 * Display help information
 */
function displayHelp(): void {
  console.log(`
Upoko - Audiobook Processing Tool

Usage: upoko [command] [options]

Commands:
  process    Add metadata tags to audiobook files (default)
  split      Split audiobook into chapter files
  help       Show this help message

Options:
  --input, -i <path>  File or audiobook folder to process
  --output, -o <dir>  Output directory (default: ./output)
  --asin <ASIN>       Use a user-selected Audible edition
  --title <title>     Book title for Audible search
  --author <author>   Book author for Audible search
  --non-interactive   Return candidates without prompting
  --json              Non-interactive JSON result
  --dry-run        Run without making actual changes
  --process-all    Process all files, including already processed ones
  --split          Tag files and then split them into chapters
  <folder>         Tag all audio files in a folder as one audiobook

Examples:
  upoko                    # Process audiobooks (add metadata)
  upoko process            # Same as above
  upoko --split            # Tag AND split audiobooks into chapters
  upoko split              # Split already-tagged audiobooks into chapters
  upoko split --dry-run    # Preview split operation
  upoko --process-all      # Reprocess all files
  upoko process ./my-book  # Tag every audio file in the folder as one audiobook
`);
}

type ProcessBatchResult = {
  status: "success" | "skipped" | "selection_required" | "failed";
  results: ProcessResult[];
};

async function processCommand(args: string[]): Promise<ProcessBatchResult> {
  const options = parseProcessArgs(args);
  if (options.help) {
    displayHelp();
    return { status: "success", results: [] };
  }
  if (options.asin && !options.inputPath) {
    throw new Error("--asin requires an explicit --input path");
  }

  const inputDir = options.inputPath ?? "./input";
  const outputDir = options.outputDir;
  const resolvedOutputDir = path.resolve(outputDir);
  const resolvedInputDir = path.resolve(inputDir);
  await ensureDirectoryExists(resolvedOutputDir);

  const logFilePath = path.join(resolvedOutputDir, "processed_files.json");
  displayAppHeader(resolvedInputDir, resolvedOutputDir, logFilePath, options.processAll, options.dryRun);
  if (options.splitAfterTagging) {
    console.log("📝 MODE: Tag + Split - Files will be tagged and then split into chapters");
  }

  const processOptions = {
    asin: options.asin,
    title: options.title,
    author: options.author,
    outputDir: resolvedOutputDir,
    nonInteractive: options.nonInteractive,
  };
  const results: ProcessResult[] = [];

  if (options.inputPath) {
    const inputStats = await fs.stat(resolvedInputDir);
    if (inputStats.isDirectory()) {
      if (options.splitAfterTagging) {
        console.warn("Folder mode tags the existing tracks; --split is not applied.");
      }
      results.push(...await processFolder(
        options.dryRun,
        resolvedInputDir,
        logFilePath,
        !options.processAll,
        processOptions,
      ));
    } else if (inputStats.isFile()) {
      results.push(await processFile(
        options.dryRun,
        options.inputPath,
        resolvedInputDir,
        logFilePath,
        !options.processAll,
        options.splitAfterTagging,
        { ...processOptions, copyInputToOutput: true },
      ));
    } else {
      throw new Error(`Input path is neither a file nor a folder: ${resolvedInputDir}`);
    }
    return summarizeResults(results);
  }

  const inputEntries = await fs.readdir(resolvedInputDir, { withFileTypes: true });
  const audiobookFolders = inputEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

  for (const folder of audiobookFolders) {
    const folderPath = path.join(resolvedInputDir, folder);
    if ((await getAudioFiles(folderPath)).length === 0) {
      continue;
    }
    if (options.splitAfterTagging) {
      console.warn(`Folder "${folder}" will be tagged as tracks; --split is not applied to folders.`);
    }
    results.push(...await processFolder(
      options.dryRun,
      folderPath,
      logFilePath,
      !options.processAll,
      processOptions,
    ));
  }

  const audioFiles = await getAudioFiles(resolvedInputDir);
  const log = await readProcessedLog(logFilePath);
  const alreadyProcessed = audioFiles.filter(
    (file) =>
      log.processedFiles[file]?.success === true ||
      log.processedFiles[path.join(inputDir, file)]?.success === true,
  ).length;
  displayFileStats(audioFiles.length, alreadyProcessed, options.processAll);

  for (const file of audioFiles) {
    const filePath = path.join(resolvedInputDir, file);
    results.push(await processFile(
      options.dryRun,
      path.join(inputDir, file),
      filePath,
      logFilePath,
      !options.processAll,
      options.splitAfterTagging,
      { ...processOptions, copyInputToOutput: true },
    ));
  }

  return summarizeResults(results);
}

function summarizeResults(results: ProcessResult[]): ProcessBatchResult {
  const status = results.some((result) => result.status === "failed")
    ? "failed"
    : results.some((result) => result.status === "selection_required")
      ? "selection_required"
      : results.length > 0 && results.every((result) => result.status === "skipped")
        ? "skipped"
        : "success";
  return { status, results };
}

/**
 * Main function to run the program from command line
 */
export async function main(): Promise<void> {
  const originalLog = console.log;
  let jsonMode = false;
  try {
    // Get command line arguments
    const args = process.argv.slice(2);
    let command = args[0]?.toLowerCase();
    let commandArgs = args;

    // Check if first argument is a command or a flag
    if (command && !command.startsWith("-")) {
      // It's a command, remove it from args
      commandArgs = args.slice(1);
    } else {
      // It's a flag or no argument, default to process command
      command = "process";
    }

    jsonMode =
      command === "process" &&
      (commandArgs.includes("--json") ||
        commandArgs.includes("--non-interactive"));
    if (jsonMode) {
      console.log = (...values: unknown[]) => console.error(...values);
    }

    // Route to appropriate command
    switch (command) {
      case "help":
      case "--help":
      case "-h":
        displayHelp();
        break;
      
      case "split":
        await split(commandArgs);
        break;
      
      case "process":
        {
          const result = await processCommand(commandArgs);
          if (jsonMode) {
            process.stdout.write(`${JSON.stringify(result)}\n`);
          } else {
            console.log("\n🎉 Processing complete!");
          }
          if (result.status === "failed") {
            process.exitCode = 1;
          } else if (result.status === "selection_required") {
            process.exitCode = 2;
          }
        }
        break;
      
      default:
        console.error(`Unknown command: ${command}`);
        console.log('Run "upoko help" for usage information.');
        process.exit(1);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (jsonMode) {
      process.stdout.write(`${JSON.stringify({ status: "failed", error: message })}\n`);
    } else {
      console.error("Operation failed:", error);
    }
    process.exitCode = 1;
  } finally {
    console.log = originalLog;
    closePrompts();
  }
}