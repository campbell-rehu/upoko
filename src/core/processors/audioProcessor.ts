import path from "path";
import fs from "fs/promises";
import NodeID3 from "node-id3";
import { run } from "../../util.js";
import { AudioMetadata } from "./metadataBuilder.js";
import { FFmpegService } from "../services/ffmpegService.js";
import { validateChapters } from "./chapterValidator.js";

export async function hasValidEmbeddedChapters(filePath: string): Promise<boolean> {
  const extension = path.extname(filePath).toLowerCase();
  if (extension !== ".m4b" && extension !== ".m4a") {
    return false;
  }

  const chapters = await FFmpegService.extractChaptersFromM4B(filePath);
  if (!chapters?.length) {
    return false;
  }

  const audioInfo = await FFmpegService.getAudioInfo(filePath);
  const validation = validateChapters(chapters, audioInfo.duration);
  if (!validation.isValid) {
    console.warn(
      `Embedded chapters in "${path.basename(filePath)}" are invalid; processing will replace them.`,
      validation.errors,
    );
  }
  return validation.isValid;
}

/**
 * Add tags to an MP3 file
 * @param tags The metadata tags to add
 * @param mp3file The file path or buffer
 */
export function addTags(tags: any, mp3file: any): void {
  const taggedBuffer = NodeID3.write(tags, mp3file);
  if (!taggedBuffer) {
    throw new Error("Failed to write tags to the MP3 file");
  }
  // Removed verbose output for cleaner logs
}

/**
 * Remove existing tags from an MP3 file
 * @param mp3file The file path or buffer
 * @returns The buffer with tags removed
 */
export function removeTags(mp3file: any): void {
  const removedBuffer = NodeID3.removeTags(mp3file);
  if (!removedBuffer) {
    throw new Error("Failed to remove tags from the MP3 file");
  }
  // Removed verbose output for cleaner logs
}

/**
 * Process audio file with metadata
 * @param dryRunMode Whether to run in dry mode (no actual changes)
 * @param filePath Path to the audio file
 * @param metadata The metadata to apply
 */
export async function processAudioFile(
  dryRunMode: boolean,
  filePath: string,
  metadata: any,
): Promise<void> {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".m4b" || extension === ".m4a") {
    if (dryRunMode) {
      return;
    }

    const tempDir = await fs.mkdtemp(
      path.join(path.dirname(filePath), ".upoko-"),
    );
    const stagedPath = path.join(tempDir, path.basename(filePath));
    try {
      await FFmpegService.addMetadataToFile(filePath, stagedPath, metadata);
      await FFmpegService.getAudioInfo(stagedPath);
      await fs.rename(stagedPath, filePath);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
    return;
  }

  run(dryRunMode, removeTags, filePath);
  run(dryRunMode, addTags, metadata, filePath);
}

/**
 * Convert filename to search keywords
 * @param filename The filename to process
 * @returns The processed keywords
 */
export function filenameToKeywords(filename: string): string {
  // Remove file extension
  const nameWithoutExt = path.parse(filename).name;

  // Replace underscores, dashes, and dots with spaces
  let keywords = nameWithoutExt.replace(/[_\-.]+/g, " ");

  // Remove common audiobook markers that might be in filenames
  keywords = keywords.replace(
    /\b(unabridged|audiobook|mp3|m4b|aax|audio)\b/gi,
    "",
  );

  // Clean up extra spaces
  keywords = keywords.replace(/\s+/g, " ").trim();

  return keywords;
}