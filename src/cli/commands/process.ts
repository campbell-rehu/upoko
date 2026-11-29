import path from "path";
import fs from "fs/promises";
import { run } from "../../util.js";
import {
  filenameToKeywords,
  hasValidEmbeddedChapters,
  processAudioFile,
} from "../../core/processors/audioProcessor.js";
import { buildAudioMetadata, generateOutputFilename } from "../../core/processors/metadataBuilder.js";
import {
  searchAudibleBooks,
  getProductByAsin,
  getBookInfo,
  getChaptersByAsin,
  getImageFromUrl,
} from "../../core/services/audibleService.js";
import type { AudibleSearchQuery } from "../../core/services/audibleService.js";
import {
  isFileProcessed,
  markFileProcessed,
  copyFile,
  renameFile,
  createOutputDirectory,
  getAudioFiles,
  readProcessedLog,
} from "../../core/services/fileService.js";
import { 
  AudibleSearchResponse,
  ChapterSplitConfig,
  SplitOptions,
  AudioFormat,
} from "../../core/models/types.js";
import type { AudibleProduct } from "../../core/models/types.js";
import { displaySearchResults, displayProductDetail } from "../ui/display.js";
import {
  question,
  promptForSearchSelection,
  promptForManualKeywords,
  parseUserSelection,
} from "../ui/prompts.js";
import { mapAndJoinOnField } from "../../util.js";
import { splitAudioByChapters } from "../../core/processors/audioSplitter.js";

export interface ProcessOptions {
  asin?: string;
  title?: string;
  author?: string;
  outputDir?: string;
  nonInteractive?: boolean;
  copyInputToOutput?: boolean;
}

export interface ProcessResult {
  status: "success" | "skipped" | "selection_required" | "failed";
  inputPath: string;
  outputPath?: string;
  asin?: string;
  title?: string;
  candidates?: AudibleProduct[];
  error?: string;
}

/**
 * Display search results and prompt for selection or manual keyword input
 * @param searchResults The API response to display
 * @returns Promise resolving to the selected product ASIN or null if manual search requested
 */
async function handleSearchResults(
  searchResults: AudibleSearchResponse,
): Promise<string | null> {
  displaySearchResults(searchResults);
  
  const hasProducts = searchResults.products && searchResults.products.length > 0;
  const answer = await promptForSearchSelection(searchResults.total_results, hasProducts);
  
  if (answer === null) {
    return null; // Manual search requested
  }

  const selectedIndex = parseUserSelection(answer, searchResults.products.length);
  
  if (selectedIndex === -1) {
    console.error(
      "Invalid selection. Please enter a valid number from the list.",
    );
    return handleSearchResults(searchResults);
  }

  return searchResults.products[selectedIndex].asin;
}

async function selectAudibleProduct(
  options: ProcessOptions,
  fallbackKeywords: string,
): Promise<
  | { asin: string }
  | { status: "selection_required"; candidates: AudibleProduct[] }
> {
  if (options.asin) {
    return { asin: options.asin };
  }

  let query: string | AudibleSearchQuery =
    options.title || options.author
      ? { title: options.title, author: options.author }
      : fallbackKeywords;

  while (true) {
    const queryDescription =
      typeof query === "string"
        ? query
        : [query.title, query.author].filter(Boolean).join(" ");
    console.log(`   🔍 Searching: "${queryDescription}"`);

    const searchResults = await searchAudibleBooks(query);
    if (options.nonInteractive) {
      return {
        status: "selection_required",
        candidates: searchResults.products,
      };
    }

    const selectedAsin = await handleSearchResults(searchResults);
    if (selectedAsin !== null) {
      return { asin: selectedAsin };
    }

    query = await promptForManualKeywords();
  }
}

/**
 * Process a single file to get chapters information and add tags
 * @param dryRunMode Whether to run in dry mode
 * @param originalFilePath The original file path for logging
 * @param filePath The path of the file to process
 * @param logFilePath Path to the log file
 * @param skipProcessed Whether to skip already processed files
 * @param splitAfterTagging Whether to split the file into chapters after tagging
 */
export async function processFile(
  dryRunMode: boolean,
  originalFilePath: string,
  filePath: string,
  logFilePath: string,
  skipProcessed: boolean = false,
  splitAfterTagging: boolean = false,
  options: ProcessOptions = {},
): Promise<ProcessResult> {
  const filename = path.basename(filePath);
  const outputDir = options.outputDir ?? "./output";
  let workingFilePath = filePath;
  console.log(`\n📖 "${filename}"`);

  // Initial check for already processed files
  if (
    skipProcessed &&
    ((await isFileProcessed(logFilePath, originalFilePath)) ||
      (await isFileProcessed(logFilePath, filename)))
  ) {
    console.log(`   ⏭️ Already processed, skipping...`);
    return { status: "skipped", inputPath: originalFilePath };
  }

  let selectedAsin: string | null = null;
  let success = false;
  let title = "";
  let result: ProcessResult = {
    status: "failed",
    inputPath: originalFilePath,
  };

  try {
    if (
      !splitAfterTagging &&
      await hasValidEmbeddedChapters(filePath)
    ) {
      title = filename;
      success = true;
      result = { status: "skipped", inputPath: originalFilePath };
      console.log("   ⏭️ Valid embedded chapters found; leaving file unchanged.");
      return result;
    }

    const selection = await selectAudibleProduct(
      options,
      filenameToKeywords(filename),
    );
    if ("status" in selection) {
      result = {
        status: selection.status,
        inputPath: originalFilePath,
        candidates: selection.candidates,
      };
      return result;
    }
    selectedAsin = selection.asin;
    if (options.copyInputToOutput) {
      workingFilePath = path.join(outputDir, filename);
      await run(dryRunMode, copyFile, filePath, workingFilePath);
    }

    // Get product details and book information
    const [productDetail, bookInfo] = await Promise.all([
      getProductByAsin(selectedAsin),
      getBookInfo(selectedAsin),
    ]);

    displayProductDetail(productDetail);

    console.log("   📥 Fetching chapters and artwork...");
    const [chaptersData, image] = await Promise.all([
      getChaptersByAsin(selectedAsin),
      getImageFromUrl(bookInfo.image),
    ]);

    // Build metadata
    const metadata = buildAudioMetadata(productDetail, bookInfo, chaptersData, image);

    // Process the audio file
    await processAudioFile(dryRunMode, workingFilePath, metadata);

    // Generate output filename and rename
    console.log("   ✅ Tagging complete!");
    const ext = path.extname(workingFilePath).replace(".", "");
    const authors = mapAndJoinOnField()(productDetail.product.authors ?? []);
    const releaseYear = new Date(productDetail.product.release_date)
      .getFullYear()
      .toString();
    
    title = productDetail.product.title;
    const outputFilename = generateOutputFilename(title, authors, releaseYear, ext);
    const outputPath = path.join(outputDir, outputFilename);
    
    await run(dryRunMode, renameFile, workingFilePath, outputPath);

    success = true;
    result = {
      status: "success",
      inputPath: originalFilePath,
      outputPath,
      asin: selectedAsin,
      title,
    };
    
    // If splitting is requested, split the tagged file into chapters
    if (splitAfterTagging && success) {
      const taggedFilePath = dryRunMode ? workingFilePath : outputPath;
      
      // Ask user for confirmation before splitting
      const splitConfirm = options.nonInteractive
        ? "y"
        : await question(
            `\nSplit "${title}" into ${chaptersData.chapters.length} chapter files? (y/n): `,
          );
      
      if (splitConfirm.toLowerCase() === 'y' || splitConfirm.toLowerCase() === 'yes') {
        try {
          // Create split output directory
          const splitOutputDir = await createOutputDirectory(
            path.join(outputDir, "split"),
            title,
            dryRunMode
          );
          
          // Detect format from tagged file
          const format = ext as AudioFormat;
          
          // For tag+split workflow, use the chapters we just embedded
          // This avoids re-fetching from API and uses the exact same data
          const splitConfig: ChapterSplitConfig = {
            bookTitle: title,
            chapters: chaptersData.chapters,
            metadata: metadata, // Include the full metadata with image
            outputDir: splitOutputDir,
            format,
          };
          
          const splitOptions: SplitOptions = {
            inputPath: taggedFilePath,
            outputDir: splitOutputDir,
            dryRun: dryRunMode,
            overwrite: false,
            format,
          };
          
          console.log(`\nSplitting "${title}" into chapters...`);
          console.log(`Output directory: ${splitOutputDir}`);
          
          const splitResult = await splitAudioByChapters(splitConfig, splitOptions);
          
          if (splitResult.success) {
            console.log(`\nSplit files location: ${splitOutputDir}`);
          } else {
            console.error(`\n❌ Split operation failed:`);
            splitResult.errors.forEach(error => console.error(`  - ${error}`));
          }
        } catch (splitError) {
          console.error(`\n❌ Error during splitting: ${splitError}`);
        }
      } else {
        console.log("Skipping split operation.");
      }
    }
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "User chose to skip this file") {
        console.log("Skipping this file and continuing to the next one.");
        result = { status: "skipped", inputPath: originalFilePath };
      } else {
        console.error(`Error processing file ${filename}:`, error.message);
        result = {
          status: "failed",
          inputPath: originalFilePath,
          asin: selectedAsin ?? undefined,
          title: title || undefined,
          error: error.message,
        };
      }
    } else {
      console.error(`Unknown error processing file ${filename}`);
      result = {
        status: "failed",
        inputPath: originalFilePath,
        asin: selectedAsin ?? undefined,
        title: title || undefined,
        error: String(error),
      };
    }
  } finally {
    if (result.status !== "selection_required") {
      await run(
        dryRunMode,
        markFileProcessed,
        logFilePath,
        originalFilePath,
        selectedAsin ?? "",
        title,
        success,
      );
    }
  }
  return result;
}

/**
 * Tag every audio file in a folder as a track from the same audiobook.
 */
export async function processFolder(
  dryRunMode: boolean,
  folderPath: string,
  logFilePath: string,
  skipProcessed: boolean = false,
  options: ProcessOptions = {},
): Promise<ProcessResult[]> {
  const files = (await getAudioFiles(folderPath)).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
  );
  if (files.length === 0) {
    throw new Error(`No audio files found in folder: ${folderPath}`);
  }

  const filesWithValidChapters = new Set<string>();
  for (const filename of files) {
    const sourcePath = path.join(folderPath, filename);
    if (await hasValidEmbeddedChapters(sourcePath)) {
      filesWithValidChapters.add(filename);
      console.log(`   ⏭️ "${filename}" has valid embedded chapters; preserving it.`);
    }
  }
  if (filesWithValidChapters.size === files.length) {
    console.log("   All files already have valid chapters; no Audible lookup needed.");
    return files.map((filename) => ({
      status: "skipped" as const,
      inputPath: path.join(folderPath, filename),
    }));
  }

  const folderName = path.basename(path.resolve(folderPath));
  console.log(`\n📁 Audiobook folder: "${folderName}" (${files.length} files)`);
  const selection = await selectAudibleProduct(
    options,
    filenameToKeywords(folderName),
  );
  if ("status" in selection) {
    return [{
      status: selection.status,
      inputPath: folderPath,
      candidates: selection.candidates,
    }];
  }
  const selectedAsin = selection.asin;

  const [productDetail, bookInfo] = await Promise.all([
    getProductByAsin(selectedAsin),
    getBookInfo(selectedAsin),
  ]);
  displayProductDetail(productDetail);

  console.log("   📥 Fetching chapters and artwork...");
  const [chaptersData, image] = await Promise.all([
    getChaptersByAsin(selectedAsin),
    getImageFromUrl(bookInfo.image),
  ]);
  const bookMetadata = buildAudioMetadata(productDetail, bookInfo, chaptersData, image);
  const outputDir = await createOutputDirectory(
    options.outputDir ?? "./output",
    productDetail.product.title,
    dryRunMode,
  );
  const log = await readProcessedLog(logFilePath);
  const results: ProcessResult[] = [];

  for (let index = 0; index < files.length; index++) {
    const filename = files[index];
    const sourcePath = path.join(folderPath, filename);
    const logKey = path.relative(process.cwd(), sourcePath);
    console.log(`\n📖 [${index + 1}/${files.length}] "${filename}"`);

    if (filesWithValidChapters.has(filename)) {
      results.push({ status: "skipped", inputPath: sourcePath });
      continue;
    }

    if (skipProcessed && log.processedFiles[logKey]?.success === true) {
      console.log("   ⏭️ Already processed, skipping...");
      results.push({ status: "skipped", inputPath: sourcePath });
      continue;
    }

    const outputPath = path.join(outputDir, filename);
    const metadata = files.length > 1
      ? {
          ...bookMetadata,
          title: path.parse(filename).name,
          trackNumber: `${index + 1}/${files.length}`,
          chapter: [],
          tableOfContents: {
            ...bookMetadata.tableOfContents,
            elements: [],
          },
        }
      : bookMetadata;
    let result: ProcessResult = {
      status: "failed",
      inputPath: sourcePath,
      outputPath,
      asin: selectedAsin,
      title: productDetail.product.title,
    };

    try {
      await run(dryRunMode, copyFile, sourcePath, outputPath);
      await processAudioFile(dryRunMode, outputPath, metadata);
      result = {
        status: "success",
        inputPath: sourcePath,
        outputPath,
        asin: selectedAsin,
        title: productDetail.product.title,
      };
      console.log("   ✅ Tagging complete!");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.error = message;
      console.error(
        `Error processing file ${filename}:`,
        message,
      );
    } finally {
      await run(
        dryRunMode,
        markFileProcessed,
        logFilePath,
        logKey,
        selectedAsin,
        productDetail.product.title,
        result.status === "success",
      );
    }
    results.push(result);
  }

  return results;
}